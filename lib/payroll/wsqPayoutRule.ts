/**
 * Trainer Payroll has two triggers, one per kind of class (user rule, 2026-12-21):
 *
 *  - a funded class (WSQ, CASL, IBF: a TGS- code) is managed on the TMS, so its payroll record
 *    is made when the TMS class completes (job wsq_payroll_class_completed, and the Payout List
 *    as before). It carries the course title, course code, course run ID, start and end date,
 *    SSG enrolment, SSG e-attendance, manual attendance, trainer and estimated payout;
 *  - a non-WSQ class (course code C + digit) is managed on the SG storefront (ai-mms), so its
 *    record is made when the ai-mms class completes (job ai_mms_payroll_pull). It carries the
 *    course title, course code, course run ID (the ai-mms class code), start and end date,
 *    attendees, trainer and estimated payout.
 *
 * This module says when a TMS class counts as completed and which fields each record shows.
 * Pure: no DB, no network. The SQL fragment takes a server-defined alias only.
 */

/** Scheduler job that makes the payroll records of completed TMS (funded) classes. */
export const WSQ_PAYOUT_JOB_ID = 'wsq_payroll_class_completed';
/** Scheduler job that makes the payroll records of completed ai-mms (non-WSQ) classes. */
export const NON_WSQ_PAYOUT_JOB_ID = 'ai_mms_payroll_pull';

/** The nightly run looks this many days back, so a class missed one night is made the next. */
export const WSQ_PAYOUT_LOOKBACK_DAYS = 7;

/**
 * The hour (Singapore time) from which a class whose last day is today counts as completed.
 * The last class of a day ends by 11 PM; the ai-mms pull uses the same hour.
 */
export const CLASS_DAY_COMPLETED_SGT_HOUR = 23;

function checkAlias(alias: string): void {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error(`Invalid SQL alias: ${alias}`);
}

const SGT_NOW = `(NOW() AT TIME ZONE 'Asia/Singapore')`;

/**
 * SQL boolean: the class aliased `alias` (course_run) has completed. Its last day is before
 * today (Singapore), or it is today and the class day is over. A class is never paid on a
 * part-way pax: until then its last session's e-attendance may still be coming in.
 */
export function wsqClassCompletedSql(alias = 'cr'): string {
  checkAlias(alias);
  return `(${alias}.end_date < ${SGT_NOW}::date
           OR (${alias}.end_date = ${SGT_NOW}::date
               AND EXTRACT(HOUR FROM ${SGT_NOW}) >= ${CLASS_DAY_COMPLETED_SGT_HOUR}))`;
}

/** The same rule in code. `endDate` is YYYY-MM-DD; `now` any instant. */
export function wsqClassCompleted(endDate: string | null | undefined, now: Date): boolean {
  const end = String(endDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) return false;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
  const today = `${get('year')}-${get('month')}-${get('day')}`;
  if (end < today) return true;
  return end === today && Number(get('hour')) >= CLASS_DAY_COMPLETED_SGT_HOUR;
}

export type PayrollClassKind = 'wsq' | 'non_wsq';

/** The fields a payroll record shows, in table order, for each kind of class. */
export const PAYROLL_RECORD_FIELDS: Record<PayrollClassKind, string[]> = {
  wsq: [
    'Course title', 'Course code', 'Course run ID', 'Start date', 'End date',
    'SSG enrolment', 'SSG e-attendance', 'Manual attendance', 'Trainer', 'Estimated payout',
  ],
  non_wsq: [
    'Course title', 'Course code', 'Course run ID', 'Start date', 'End date',
    'Attendees', 'Trainer', 'Estimated payout',
  ],
};
