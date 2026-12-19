/**
 * Apply the ai-mms learner count to CHOSEN pending non-WSQ payouts (user decision, 2026-12-18:
 * a person picks each class; nothing is filled automatically).
 *
 * Safety:
 *  - The server re-reads ai-mms and recomputes every figure itself; the browser sends only
 *    the payout IDs to change, never a number.
 *  - Only pending rows that match exactly one ai-mms class are changed. Completed, cancelled,
 *    ambiguous and unmatched rows are skipped and reported.
 *  - A pending row with a live trainer bill is skipped (its bill would no longer match).
 *  - dryRun is the default: nothing is written unless dryRun is false.
 *  - Every change is written to payroll_manual_pax_log (old and new values).
 */
import pool from '../db';
import { DEFAULT_PAYOUT_TIERS, PayoutTier, estimatedPayout } from './calculate';
import { previewAiMmsAttendance } from './aiMmsAttendancePreview';

export interface ApplyChange {
  manualId: string;
  classTitle: string;
  trainerName: string;
  oldLearners: number;
  newLearners: number;
  oldEstimated: number;
  newEstimated: number;
  newTierPercent: number;
}

export interface ApplyResult {
  dryRun: boolean;
  requested: number;
  changes: ApplyChange[];
  skipped: { manualId: string; reason: string }[];
}

async function loadTiers(): Promise<PayoutTier[]> {
  const r = await pool.query(`SELECT payroll_tiers FROM training_provider ORDER BY id LIMIT 1`);
  const v = r.rows[0]?.payroll_tiers;
  return Array.isArray(v) && v.length > 0 ? (v as PayoutTier[]) : DEFAULT_PAYOUT_TIERS;
}

export async function applyAiMmsAttendance(opts: {
  key: string;
  manualIds: string[];
  dryRun: boolean;
  userId: string;
}): Promise<ApplyResult> {
  const wanted = Array.from(new Set(opts.manualIds.filter((s) => /^[0-9a-f-]{36}$/i.test(s))));
  const result: ApplyResult = { dryRun: opts.dryRun, requested: wanted.length, changes: [], skipped: [] };
  if (wanted.length === 0) return result;

  // Fresh read from ai-mms: the same matching the preview shows.
  const preview = await previewAiMmsAttendance(opts.key);
  const byId = new Map(preview.rows.map((r) => [r.manualId, r]));
  const ambiguous = new Set(preview.ambiguous.map((a) => a.manualId));

  const tiers = await loadTiers();
  const rowsRes = await pool.query(
    `SELECT id, class_title, trainer_name, course_fee, estimated_payout, status,
            EXISTS (SELECT 1 FROM trainer_bill tb WHERE tb.manual_class_id = payroll_manual_class.id AND tb.status <> 'voided') AS billed
       FROM payroll_manual_class WHERE id = ANY($1::uuid[])`,
    [wanted],
  );
  const rowById = new Map(rowsRes.rows.map((r) => [r.id as string, r]));

  for (const id of wanted) {
    const row = rowById.get(id);
    if (!row) { result.skipped.push({ manualId: id, reason: 'not found' }); continue; }
    if (row.status !== 'pending') { result.skipped.push({ manualId: id, reason: `status is ${row.status}` }); continue; }
    if (ambiguous.has(id)) { result.skipped.push({ manualId: id, reason: 'more than one ai-mms class matches; check by hand' }); continue; }
    const m = byId.get(id);
    if (!m) { result.skipped.push({ manualId: id, reason: 'no ai-mms class matches this row' }); continue; }
    if (row.billed) { result.skipped.push({ manualId: id, reason: 'already has a live trainer bill' }); continue; }
    if (m.oldLearners === m.newLearners) { result.skipped.push({ manualId: id, reason: 'count already matches' }); continue; }

    const fee = Number(row.course_fee) || 0;
    const { tier, amount } = estimatedPayout(m.newLearners, fee, tiers);
    result.changes.push({
      manualId: id,
      classTitle: row.class_title,
      trainerName: row.trainer_name,
      oldLearners: m.oldLearners,
      newLearners: m.newLearners,
      oldEstimated: Number(row.estimated_payout) || 0,
      newEstimated: amount,
      newTierPercent: tier?.percent ?? 0,
    });
  }

  if (opts.dryRun || result.changes.length === 0) return result;

  // Real run: one transaction, each row re-checked under its own lock.
  // The log table comes from database/migrations/payroll_manual_pax_log.sql, not from this request path.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const c of result.changes) {
      const cur = await client.query(
        `SELECT num_learners, estimated_payout FROM payroll_manual_class
          WHERE id = $1 AND status = 'pending' FOR UPDATE`,
        [c.manualId],
      );
      if (cur.rowCount !== 1) continue;
      const billed = await client.query(
        `SELECT 1 FROM trainer_bill WHERE manual_class_id = $1 AND status <> 'voided' LIMIT 1`,
        [c.manualId],
      );
      if ((billed.rowCount ?? 0) > 0) continue;
      const oldLearners = Number(cur.rows[0].num_learners) || 0;
      const oldEstimated = Number(cur.rows[0].estimated_payout) || 0;
      await client.query(
        `UPDATE payroll_manual_class
            SET num_learners = $2, tier_percent = $3, estimated_payout = $4, updated_by = $5, updated_at = now()
          WHERE id = $1`,
        [c.manualId, c.newLearners, c.newTierPercent, c.newEstimated, opts.userId],
      );
      await client.query(
        `INSERT INTO payroll_manual_pax_log (manual_class_id, old_num_learners, new_num_learners,
           old_estimated_payout, new_estimated_payout, source)
         VALUES ($1, $2, $3, $4, $5, 'ai_mms')`,
        [c.manualId, oldLearners, c.newLearners, oldEstimated, c.newEstimated],
      );
      c.oldLearners = oldLearners;
      c.oldEstimated = oldEstimated;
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
