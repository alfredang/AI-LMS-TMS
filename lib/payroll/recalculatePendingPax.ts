/**
 * Bring every PENDING trainer payout onto the actual pax (user decision, 2026-12-10).
 *
 * The actual pax is the SSG-enrolled learners who took e-attendance
 * (lib/class/actualPaxRule.ts). Payouts used to be created from the LMS enrolment
 * count, which is higher than the number of people who took the class. For each
 * pending payout this sets num_learners to the actual pax and recomputes tier_percent
 * and estimated_payout from the row's own course_fee and the payroll tiers.
 *
 * Only classes with sessions in the LMS are recalculated (user decision, 2026-12-10):
 * a class with no course_session rows (all of 2025, most of Jan-May 2026) has no
 * e-attendance data at all, not zero learners, so its payout keeps its figure and is
 * reported as `skippedNoSessions`.
 *
 * Never touched: completed and cancelled payouts (money already paid or written off),
 * and a pending payout that has a live (non-voided) trainer bill, because that bill is
 * a payable in QuickBooks and would no longer match; those are reported as
 * `skippedBilled` for Payroll to correct by hand. actual_payout is left as it is.
 * Every change is written to payroll_pax_recalc_log (old and new values), so it can be
 * reviewed or reversed. A payout that falls to 0 pax stays in the table and drops off
 * the payroll list (which shows num_learners > 0 only); it is never deleted.
 */
import pool from '../db';
import { runHasLmsSessionsSql } from '../class/actualPaxRule';
import { payrollAttendeesSql } from './payrollPaxRule';
import { syncClassAttendanceForPayroll } from './payrollPaxSync';
import { DEFAULT_PAYOUT_TIERS, PayoutTier, estimatedPayout } from './calculate';

export interface PaxRecalcChange {
  payoutId: string;
  courseRunCode: string;
  trainerName: string | null;
  oldLearners: number;
  newLearners: number;
  oldTierPercent: number | null;
  newTierPercent: number;
  oldEstimated: number | null;
  newEstimated: number;
}

export interface PaxRecalcResult {
  dryRun: boolean;
  pendingChecked: number;
  changed: number;
  droppedToZero: number;
  /** Pending payouts that would drop to 0 pax: held, never changed automatically (a person checks them). */
  heldAtZero: number;
  unchanged: number;
  skippedBilled: { payoutId: string; courseRunCode: string; oldLearners: number; actualPax: number }[];
  skippedNoSessions: number;
  changes: PaxRecalcChange[];
}

async function loadTiers(): Promise<PayoutTier[]> {
  const r = await pool.query(`SELECT payroll_tiers FROM training_provider ORDER BY id LIMIT 1`);
  const v = r.rows[0]?.payroll_tiers;
  return Array.isArray(v) && v.length > 0 ? (v as PayoutTier[]) : DEFAULT_PAYOUT_TIERS;
}

export async function recalculatePendingPayoutPax(opts: { dryRun: boolean; sync?: boolean; month?: string }): Promise<PaxRecalcResult> {
  const tiers = await loadTiers();
  // Optional: only the classes that ended in one month (YYYY-MM), so a month can be checked and approved alone.
  const monthOk = !opts.month || /^\d{4}-\d{2}$/.test(opts.month);
  if (!monthOk) throw new Error('month must be YYYY-MM');
  const monthSql = opts.month
    ? `AND cr.end_date >= ($1 || '-01')::date AND cr.end_date < (($1 || '-01')::date + INTERVAL '1 month')`
    : '';
  const monthParams = opts.month ? [opts.month] : [];
  // Copy each pending class's SSG e-attendance into the TMS first (the preview too), so the pax is
  // the real count. Only the TMS attendance table is written; no payout changes unless !dryRun.
  // A class whose sync failed keeps its current pax: its TMS rows may be incomplete, and a pax of 0
  // from them would drop the payout.
  const failedSync = new Set<string>();
  if (opts.sync) {
    const pending = await pool.query(
      `SELECT DISTINCT tp.course_run_id AS id FROM trainer_payout tp JOIN course_run cr ON cr.id = tp.course_run_id
        WHERE tp.status = 'pending' ${monthSql}`,
      monthParams,
    );
    for (const p of pending.rows) {
      const s = await syncClassAttendanceForPayroll(p.id);
      if (s.errors.length || !s.synced) {
        failedSync.add(p.id);
        console.warn('payroll recalc: attendance sync', p.id, s.errors.slice(0, 2).join('; '));
      }
    }
  }
  const rows = await pool.query(`
    SELECT tp.id, tp.course_run_id, cr.course_run_id AS course_run_code, crt.trainer_name,
           tp.num_learners, tp.course_fee, tp.tier_percent, tp.estimated_payout,
           EXISTS (SELECT 1 FROM trainer_bill tb WHERE tb.payout_id = tp.id AND tb.status <> 'voided') AS billed,
           ${runHasLmsSessionsSql('cr')} AS has_sessions,
           ${payrollAttendeesSql('cr')} AS actual_pax
      FROM trainer_payout tp
      JOIN course_run cr ON cr.id = tp.course_run_id
      LEFT JOIN course_run_trainer crt ON crt.course_run_id = tp.course_run_id AND crt.trainer_id = tp.trainer_id
     WHERE tp.status = 'pending'
     ${monthSql}
     ORDER BY cr.end_date DESC NULLS LAST, cr.course_run_id`, monthParams);

  const result: PaxRecalcResult = {
    dryRun: opts.dryRun, pendingChecked: rows.rows.length, changed: 0, droppedToZero: 0, heldAtZero: 0,
    unchanged: 0, skippedBilled: [], skippedNoSessions: 0, changes: [],
  };

  for (const r of rows.rows) {
    if (!r.has_sessions) { result.skippedNoSessions++; continue; }
    if (failedSync.has(r.course_run_id)) { result.unchanged++; continue; }
    const oldLearners = Number(r.num_learners) || 0;
    const actual = Number(r.actual_pax) || 0;
    // Never cut a payout to 0 automatically: a class with no attendance on the TMS may be a read
    // problem, not a real absence. Held for a person to check; the payout keeps its figure.
    if (actual === 0 && oldLearners > 0) { result.heldAtZero++; continue; }
    const fee = Number(r.course_fee) || 0;
    const { tier, amount } = estimatedPayout(actual, fee, tiers);
    const newTier = tier?.percent ?? 0;
    const sameFigures = oldLearners === actual
      && Number(r.tier_percent ?? 0) === newTier
      && Number(r.estimated_payout ?? 0) === amount;
    if (sameFigures) { result.unchanged++; continue; }
    if (r.billed) {
      if (oldLearners !== actual) {
        result.skippedBilled.push({ payoutId: r.id, courseRunCode: r.course_run_code, oldLearners, actualPax: actual });
      } else {
        result.unchanged++;
      }
      continue;
    }
    result.changes.push({
      payoutId: r.id, courseRunCode: r.course_run_code, trainerName: r.trainer_name,
      oldLearners, newLearners: actual,
      oldTierPercent: r.tier_percent === null ? null : Number(r.tier_percent), newTierPercent: newTier,
      oldEstimated: r.estimated_payout === null ? null : Number(r.estimated_payout), newEstimated: amount,
    });
  }
  result.changed = result.changes.length;
  result.droppedToZero = result.changes.filter(c => c.newLearners === 0).length;
  if (opts.dryRun || result.changes.length === 0) return result;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.payroll_pax_recalc_log (
        id bigserial PRIMARY KEY,
        payout_id uuid NOT NULL,
        old_num_learners int, new_num_learners int,
        old_tier_percent numeric, new_tier_percent numeric,
        old_estimated_payout numeric, new_estimated_payout numeric,
        run_at timestamptz NOT NULL DEFAULT now()
      )`);
    for (const c of result.changes) {
      // Re-check under the row lock: only a payout that is still pending and unbilled.
      const upd = await client.query(
        `UPDATE trainer_payout tp
            SET num_learners = $2, tier_percent = $3, estimated_payout = $4, updated_at = now()
          WHERE tp.id = $1 AND tp.status = 'pending'
            AND EXISTS (SELECT 1 FROM course_session s
                         WHERE s.course_run_id = tp.course_run_id AND NOT COALESCE(s.deleted, false))
            AND NOT EXISTS (SELECT 1 FROM trainer_bill tb WHERE tb.payout_id = tp.id AND tb.status <> 'voided')`,
        [c.payoutId, c.newLearners, c.newTierPercent, c.newEstimated]);
      if (upd.rowCount === 1) {
        await client.query(
          `INSERT INTO payroll_pax_recalc_log
             (payout_id, old_num_learners, new_num_learners, old_tier_percent, new_tier_percent,
              old_estimated_payout, new_estimated_payout)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [c.payoutId, c.oldLearners, c.newLearners, c.oldTierPercent, c.newTierPercent, c.oldEstimated, c.newEstimated]);
      }
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  return result;
}
