/**
 * Make the payroll records (trainer_payout, Pending) of completed TMS classes: one row per class
 * and trainer on it. Rule: lib/payroll/wsqPayoutRule.ts (when a class is completed) and
 * lib/class/actualPaxRule.ts (the pax). Three callers, one function:
 *   - the class trigger (wsqClassCompletedTrigger.ts), when a class's last session ends;
 *   - job payroll_sanity_check, daily, classes that ended in the last 7 days;
 *   - the Payout List (GET /api/payroll/payouts), for the months it shows.
 * A class and trainer already in payroll is never touched, so nothing is made twice and a
 * number is never reissued. Payroll switched off → the job reads and writes nothing.
 */
import pool from '../db';
import { attendanceComparisonColumnsSql } from '../class/actualPaxRule';
import { payrollAttendeesSql } from './payrollPaxRule';
import { syncClassAttendanceForPayroll } from './payrollPaxSync';
import { DEFAULT_PAYOUT_TIERS, PayoutTier, estimatedPayout } from './calculate';
import { ensureBillNoColumn, BILL_NO_LOCK_NAMESPACE } from './billNo';
import { ensurePayoutColumns } from './ensurePayoutColumns';
import { getPayrollEnabled } from './featureFlag';
import { WSQ_PAYOUT_LOOKBACK_DAYS, wsqClassCompletedAtSql, wsqClassCompletedSql } from './wsqPayoutRule';

/** Which classes to look at, by end date: one calendar month, the last N months, or the last N days. */
export type WsqPayoutWindow = { month: string } | { months: number } | { days: number };

export interface WsqPayoutRow {
  courseRunId: string;
  courseRunCode: string | null;
  courseTitle: string | null;
  courseCode: string | null;
  startDate: string | null;
  endDate: string | null;
  trainerName: string | null;
  /** SSG enrolment (Confirmed), SSG e-attendance and manual attendance; null when not asked for. */
  enrolled: number | null;
  eAttendance: number | null;
  manualAttendance: number | null;
  /** Pax paid on: SSG-enrolled learners who took e-attendance. */
  pax: number;
  courseFee: number;
  tierPercent: number;
  estimatedPayout: number;
  action: 'create' | 'no_pax';
}

export interface WsqPayoutResult {
  dryRun: boolean;
  /** Class and trainer pairs that completed in the window and have no payroll record yet. */
  candidates: number;
  created: number;
  rows: WsqPayoutRow[];
}

export async function loadPayrollTiers(): Promise<PayoutTier[]> {
  try {
    const r = await pool.query(`SELECT payroll_tiers FROM training_provider ORDER BY id LIMIT 1`);
    const v = r.rows[0]?.payroll_tiers;
    if (Array.isArray(v) && v.length > 0) return v as PayoutTier[];
  } catch (e) {
    console.warn('payroll: failed to load tiers, using defaults', e);
  }
  return DEFAULT_PAYOUT_TIERS;
}

function windowSql(w: WsqPayoutWindow): { sql: string; param: string } {
  if ('month' in w) {
    if (!/^\d{4}-\d{2}$/.test(w.month)) throw new Error('month must be YYYY-MM');
    return {
      sql: `cr.end_date >= ($1 || '-01')::date
        AND cr.end_date <= LEAST((($1 || '-01')::date + INTERVAL '1 month' - INTERVAL '1 day')::date, CURRENT_DATE)`,
      param: w.month,
    };
  }
  if ('months' in w) {
    return {
      sql: `cr.end_date <= CURRENT_DATE AND cr.end_date >= (CURRENT_DATE - ($1 || ' months')::interval)`,
      param: String(Math.max(1, Math.floor(w.months))),
    };
  }
  return {
    sql: `cr.end_date >= ((NOW() AT TIME ZONE 'Asia/Singapore')::date - $1::int)`,
    param: String(Math.max(0, Math.floor(w.days))),
  };
}

export async function createWsqPayoutRows(opts: {
  window: WsqPayoutWindow;
  dryRun: boolean;
  tiers?: PayoutTier[];
  /** Also read SSG enrolment, e-attendance and manual attendance for the report (three more counts per class). */
  details?: boolean;
  /**
   * Copy each candidate class's SSG e-attendance into the TMS before counting its pax (the class
   * trigger and the sanity check). The Payout List page does not, to stay quick; a missed copy
   * is corrected by the pax recalculation while the payout is pending.
   */
  syncFirst?: boolean;
}): Promise<WsqPayoutResult> {
  const tiers = opts.tiers ?? (await loadPayrollTiers());
  const win = windowSql(opts.window);

  if (opts.syncFirst) {
    const toSync = await pool.query(
      `SELECT DISTINCT cr.id
         FROM course_run cr
         INNER JOIN course_run_trainer crt ON crt.course_run_id = cr.id
        WHERE cr.end_date IS NOT NULL
          AND ${win.sql}
          AND cr.class_status::text = 'Confirmed'
          AND NOT COALESCE(cr.is_deleted, false)
          AND crt.trainer_id IS NOT NULL
          AND ${wsqClassCompletedSql('cr')}
          AND NOT EXISTS (
            SELECT 1 FROM trainer_payout tp
             WHERE tp.course_run_id = cr.id AND tp.trainer_id = crt.trainer_id
          )`,
      [win.param],
    );
    for (const row of toSync.rows) {
      const s = await syncClassAttendanceForPayroll(row.id);
      if (s.errors.length) console.warn('payroll: attendance sync for pax', row.id, s.errors.slice(0, 2).join('; '));
    }
  }

  // Every (class, trainer) pair of a Confirmed class that completed in the window and is not
  // in payroll yet. Trainers come from the course_run_trainer junction (canonical).
  const candidates = await pool.query(
    `SELECT
        cr.id               AS course_run_id,
        cr.course_run_id    AS course_run_code,
        c.title             AS course_title,
        c.course_code       AS course_code,
        c.course_fee        AS course_fee,
        cr.start_date::text AS start_date,
        cr.end_date::text   AS end_date,
        crt.trainer_id      AS trainer_id,
        crt.trainer_name    AS trainer_name,
        ${opts.details ? `${attendanceComparisonColumnsSql('cr')},` : ''}
        -- Payroll pax: attendees per session, the highest session (payrollPaxRule).
        ${payrollAttendeesSql('cr')} AS num_learners
      FROM course_run cr
      LEFT JOIN course c ON c.id = cr.course_id
      INNER JOIN course_run_trainer crt ON crt.course_run_id = cr.id
      WHERE cr.end_date IS NOT NULL
        AND ${win.sql}
        AND cr.class_status::text = 'Confirmed'
        AND NOT COALESCE(cr.is_deleted, false)
        AND crt.trainer_id IS NOT NULL
        AND ${wsqClassCompletedSql('cr')}
        AND NOT EXISTS (
          SELECT 1 FROM trainer_payout tp
           WHERE tp.course_run_id = cr.id AND tp.trainer_id = crt.trainer_id
        )
      ORDER BY cr.end_date, cr.course_run_id, crt.trainer_id`,
    [win.param],
  );

  const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
  const rows: WsqPayoutRow[] = [];
  const toInsert: (string | number)[][] = [];
  for (const row of candidates.rows) {
    const pax = Number(row.num_learners) || 0;
    const courseFee = Number(row.course_fee) || 0;
    const { tier, amount } = estimatedPayout(pax, courseFee, tiers);
    rows.push({
      courseRunId: row.course_run_id,
      courseRunCode: row.course_run_code ?? null,
      courseTitle: row.course_title ?? null,
      courseCode: row.course_code ?? null,
      startDate: row.start_date,
      endDate: row.end_date,
      trainerName: row.trainer_name ?? null,
      enrolled: opts.details ? num(row.enrolled_ssg) : null,
      eAttendance: opts.details ? num(row.e_attendance) : null,
      manualAttendance: opts.details ? num(row.manual_attendance) : null,
      pax,
      courseFee,
      tierPercent: tier?.percent ?? 0,
      estimatedPayout: amount,
      // No SSG learner took e-attendance: nothing to pay, so no record (looked at again next run).
      action: pax < 1 ? 'no_pax' : 'create',
    });
    if (pax < 1) continue;
    toInsert.push([row.course_run_id, row.trainer_id, pax, courseFee, tier?.percent ?? 0, amount, row.start_date]);
  }

  const result: WsqPayoutResult = { dryRun: opts.dryRun, candidates: rows.length, created: 0, rows };
  if (opts.dryRun || toInsert.length === 0) return result;

  // Each new row gets its Bill No here, at creation: TX<YYMMDD> from the class start date,
  // then a per-day sequence continuing past the highest suffix already used that day (across
  // BOTH payout tables). Built in SQL so a whole batch is numbered in one atomic statement,
  // under the bill-number advisory lock (key 0 = "all days"): two callers at once (the job and
  // an open Payout List) would otherwise number the same fresh rows identically.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock($1, 0)`, [BILL_NO_LOCK_NAMESPACE]);
    // Chunked so the bound-parameter count stays well under Postgres' 65535 limit.
    const CHUNK = 500;
    for (let start = 0; start < toInsert.length; start += CHUNK) {
      const batch = toInsert.slice(start, start + CHUNK);
      const valuesSql = batch
        .map((_, k) => {
          const b = k * 7;
          return `($${b + 1}::uuid, $${b + 2}::uuid, $${b + 3}::int, $${b + 4}::numeric, $${b + 5}::numeric, $${b + 6}::numeric, $${b + 7}::date)`;
        })
        .join(', ');
      const ins = await client.query(
        `WITH input (course_run_id, trainer_id, num_learners, course_fee, tier_percent, estimated_payout, class_date)
                AS (VALUES ${valuesSql}),
         -- Only rows that don't already have a payout: numbering must not leave
         -- gaps for pairs that are about to be skipped by ON CONFLICT.
         fresh AS (
           SELECT i.* FROM input i
            WHERE NOT EXISTS (
              SELECT 1 FROM trainer_payout t
               WHERE t.course_run_id = i.course_run_id AND t.trainer_id = i.trainer_id
            )
         ),
         used AS (
           SELECT day_prefix, MAX(suffix) AS max_suffix FROM (
             SELECT substring(bill_no FROM 1 FOR 8) AS day_prefix,
                    NULLIF(regexp_replace(substring(bill_no FROM 9), '\\D', '', 'g'), '')::bigint AS suffix
               FROM trainer_payout WHERE bill_no IS NOT NULL
             UNION ALL
             SELECT substring(bill_no FROM 1 FOR 8),
                    NULLIF(regexp_replace(substring(bill_no FROM 9), '\\D', '', 'g'), '')::bigint
               FROM payroll_manual_class WHERE bill_no IS NOT NULL
           ) x GROUP BY day_prefix
         )
         INSERT INTO trainer_payout
            (course_run_id, trainer_id, num_learners, course_fee, tier_percent, estimated_payout, bill_no)
         SELECT f.course_run_id, f.trainer_id, f.num_learners, f.course_fee, f.tier_percent, f.estimated_payout,
                CASE WHEN f.class_date IS NULL THEN NULL ELSE
                  'TX' || to_char(f.class_date, 'YYMMDD')
                       || lpad((COALESCE(u.max_suffix, 0)
                                + row_number() OVER (PARTITION BY f.class_date
                                                     ORDER BY f.course_run_id, f.trainer_id))::text, 2, '0')
                END
           FROM fresh f
           LEFT JOIN used u ON u.day_prefix = 'TX' || to_char(f.class_date, 'YYMMDD')
         ON CONFLICT (course_run_id, trainer_id) DO NOTHING
         RETURNING id`,
        batch.flat(),
      );
      result.created += ins.rowCount ?? 0;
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

export type WsqPayrollOutcome =
  | { status: 'skipped'; reason: string }
  | { status: 'ran'; lookbackDays: number; result: WsqPayoutResult };

/** Payroll records for TMS classes that completed in the last days (class trigger, sanity check, by hand). */
export async function runWsqPayrollClassCompleted(opts: { dryRun: boolean; days?: number }): Promise<WsqPayrollOutcome> {
  // Only a definite false stops it (a null flag read fails on its own query, as elsewhere).
  if ((await getPayrollEnabled()) === false) {
    return { status: 'skipped', reason: 'payroll is switched off' };
  }
  const days = Number.isFinite(opts.days) && (opts.days as number) >= 0
    ? Math.min(366, Math.floor(opts.days as number))
    : WSQ_PAYOUT_LOOKBACK_DAYS;
  await ensureBillNoColumn();
  await ensurePayoutColumns();
  // Both the class trigger and the sanity check come here: each class's SSG attendance is copied
  // first, so its pax is the real count (lib/payroll/payrollPaxRule.ts).
  const result = await createWsqPayoutRows({ window: { days }, dryRun: opts.dryRun, details: true, syncFirst: true });
  return { status: 'ran', lookbackDays: days, result };
}

/**
 * Milliseconds until the next Confirmed class completes (its last session's end plus the
 * grace), or null when none does today or tomorrow. Read by the class trigger to set its timer.
 */
export async function msToNextWsqClassEnd(): Promise<number | null> {
  const r = await pool.query(
    `SELECT EXTRACT(EPOCH FROM (MIN(x.completed_at) - (NOW() AT TIME ZONE 'Asia/Singapore'))) * 1000 AS ms
       FROM (SELECT ${wsqClassCompletedAtSql('cr')} AS completed_at
               FROM course_run cr
              WHERE cr.end_date IS NOT NULL
                AND cr.end_date >= (NOW() AT TIME ZONE 'Asia/Singapore')::date
                AND cr.end_date <= (NOW() AT TIME ZONE 'Asia/Singapore')::date + 1
                AND cr.class_status::text = 'Confirmed'
                AND NOT COALESCE(cr.is_deleted, false)) x
      WHERE x.completed_at > (NOW() AT TIME ZONE 'Asia/Singapore')`,
  );
  const ms = r.rows[0]?.ms;
  return ms === null || ms === undefined ? null : Number(ms);
}
