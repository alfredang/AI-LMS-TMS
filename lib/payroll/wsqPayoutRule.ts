/**
 * Trainer Payroll is triggered by the class itself, not by a Scheduler job (user rules,
 * 2026-12-21: "auto trigger to the payroll once the class is completed", with "a scheduler to
 * do a sanity check that all the classes are added"):
 *
 *  - a funded class (WSQ, CASL, IBF: a TGS- code) is managed on the TMS. When its last session
 *    ends, the TMS makes its payroll record (lib/payroll/wsqClassCompletedTrigger.ts: a timer
 *    set for the class's own end time). It carries the course title, course code, course run
 *    ID, start and end date, SSG enrolment, SSG e-attendance, manual attendance, trainer and
 *    estimated payout;
 *  - a non-WSQ class (course code C + digit) is managed on the SG storefront (ai-mms), which
 *    tells the TMS when the class is done (POST /api/external/ai-mms-class-completed). Its
 *    record carries the course title, course code, course run ID (the ai-mms class code),
 *    start and end date, attendees, trainer and estimated payout;
 *  - one Scheduler job, payroll_sanity_check, checks every day that each completed class of
 *    both kinds is in payroll and adds the ones a trigger missed.
 *
 * This module says when a TMS class counts as completed and which fields each record shows.
 * Pure: no DB, no network. The SQL fragments take a server-defined alias only.
 */

/** The one Scheduler job of Trainer Payroll: the daily check that every completed class is in payroll. */
export const PAYROLL_SANITY_JOB_ID = 'payroll_sanity_check';
/** The two nightly jobs the class triggers replaced; start-up removes their Scheduler rows. */
export const REPLACED_PAYROLL_JOB_IDS = ['wsq_payroll_class_completed', 'ai_mms_payroll_pull'];

/** The sanity check looks this many days back, so a class missed one day is made the next. */
export const WSQ_PAYOUT_LOOKBACK_DAYS = 7;
/** The class trigger looks this far back: today's classes, and last night's after a restart. */
export const CLASS_TRIGGER_LOOKBACK_DAYS = 2;

/**
 * A class is completed this long after its last session ends, so the last session's
 * attendance (check-in, trainer mark, SSG e-attendance) is in before the pax is counted.
 */
export const CLASS_COMPLETED_GRACE_MINUTES = 30;
/** End time of the last day for a class whose last day has no session with a time (HH:MM, Singapore). */
export const CLASS_DAY_END_FALLBACK = '23:00';

function checkAlias(alias: string): void {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error(`Invalid SQL alias: ${alias}`);
}

const SGT_NOW = `(NOW() AT TIME ZONE 'Asia/Singapore')`;
const HHMM = `'^([01][0-9]|2[0-3]):[0-5][0-9]'`;

/**
 * SQL timestamp (Singapore wall clock): the moment the class aliased `alias` (course_run)
 * completes. The latest end time of its sessions on its last day, plus the grace; the
 * fallback time when that day has no session with a time. Session dates are stored as text,
 * YYYYMMDD from SSG or YYYY-MM-DD, so they are compared digits only.
 */
export function wsqClassCompletedAtSql(alias = 'cr'): string {
  checkAlias(alias);
  return `(${alias}.end_date::date
           + COALESCE((SELECT MAX(LEFT(pcs.end_time, 5))
                         FROM course_session pcs
                        WHERE pcs.course_run_id = ${alias}.id
                          AND NOT COALESCE(pcs.deleted, false)
                          AND pcs.end_time ~ ${HHMM}
                          AND regexp_replace(COALESCE(NULLIF(pcs.end_date, ''), pcs.start_date, ''), '[^0-9]', '', 'g')
                              = to_char(${alias}.end_date::date, 'YYYYMMDD')),
                      '${CLASS_DAY_END_FALLBACK}')::time
           + INTERVAL '${CLASS_COMPLETED_GRACE_MINUTES} minutes')`;
}

/**
 * SQL boolean: the class aliased `alias` (course_run) has completed. A class is never paid
 * on a part-way pax: until its last session is over, attendance may still be coming in.
 */
export function wsqClassCompletedSql(alias = 'cr'): string {
  checkAlias(alias);
  return `(${alias}.end_date IS NOT NULL AND ${SGT_NOW} >= ${wsqClassCompletedAtSql(alias)})`;
}

/**
 * The same rule in code. `endDate` is YYYY-MM-DD, `lastSessionEnd` the latest end time
 * (HH:MM) of the sessions on that day, `now` any instant.
 */
export function wsqClassCompleted(
  endDate: string | null | undefined,
  now: Date,
  lastSessionEnd?: string | null,
): boolean {
  const end = String(endDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) return false;
  const t = String(lastSessionEnd || '').slice(0, 5);
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : CLASS_DAY_END_FALLBACK;
  // Singapore has no daylight saving: +08:00 all year.
  const completedAt = new Date(`${end}T${time}:00+08:00`).getTime() + CLASS_COMPLETED_GRACE_MINUTES * 60_000;
  return now.getTime() >= completedAt;
}

/**
 * How long the class trigger sleeps: until the next class completes, never less than
 * `minMs` (so a burst of classes ending together is one run) and never more than `maxMs`
 * (so a class confirmed, rescheduled or given a trainer after the timer was set is still seen).
 */
export function classTriggerDelayMs(msToNextClassEnd: number | null, minMs = 60_000, maxMs = 3_600_000): number {
  if (msToNextClassEnd === null || !Number.isFinite(msToNextClassEnd)) return maxMs;
  return Math.min(maxMs, Math.max(minMs, Math.ceil(msToNextClassEnd)));
}

export type PayrollClassKind = 'wsq' | 'non_wsq';

/** The fields a payroll record shows, in table order, for each kind of class. */
export const PAYROLL_RECORD_FIELDS: Record<PayrollClassKind, string[]> = {
  wsq: [
    'Course title', 'Course code', 'Course run ID', 'Start date', 'End date',
    'SSG enrolment', 'SSG e-attendance', 'Manual attendance', 'Trainer', 'Trainer email', 'Trainer contact', 'Estimated payout',
  ],
  non_wsq: [
    'Course title', 'Course code', 'Course run ID', 'Start date', 'End date',
    'Attendees', 'Trainer', 'Trainer email', 'Trainer contact', 'Estimated payout',
  ],
};

/**
 * Order of the payroll table: the latest class first, by end date and then start date
 * (user request, 2026-12-21: "sort from latest to oldest"). A row with no date goes last.
 */
export function comparePayrollRowsLatestFirst(
  a: { end_date?: string | null; start_date?: string | null },
  b: { end_date?: string | null; start_date?: string | null },
): number {
  for (const k of ['end_date', 'start_date'] as const) {
    const x = String(a[k] || '').slice(0, 10);
    const y = String(b[k] || '').slice(0, 10);
    if (x === y) continue;
    if (!x) return 1;
    if (!y) return -1;
    return y.localeCompare(x);
  }
  return 0;
}
