/**
 * Due dates of the six Direct Application and Company Application invoices (user rules, 2026-12-24).
 *
 * Nothing here is a fixed date. Each due date is worked out from the course's own dates when the
 * invoice is made. The day counts are the only constants, and they live in this file.
 *
 * Company Application
 *   - main tax invoice: the "30 Days Term" from the QuickBooks Terms list (Terms dropdown); QuickBooks
 *     works out the due date from the invoice date, so no DueDate is sent.
 *   - grant invoice: DueDate = course end date + 60 days.
 *   - Enhanced SFEC invoice: DueDate = course end date + 30 days.
 *
 * Direct Application (no Terms selected on any of the three)
 *   - main tax invoice: DueDate = the day before the class start date (class starts 25 Dec 2026 -> due 24 Dec 2026).
 *   - grant invoice: DueDate = course end date + 60 days.
 *   - SkillsFuture Credit invoice: DueDate = course end date + 30 days.
 *
 * Pure: no QuickBooks, no database. Tested in tests/invoice-due-date-rule.test.ts.
 */

/** Company main tax invoice: the QuickBooks Term whose due date QuickBooks works out. */
export const CA_MAIN_TERM_NAME = '30 Days Term';

/** Direct Application main tax invoice: due this many days before the class start date. */
export const DA_MAIN_DUE_DAYS_BEFORE_START = 1;
/** Grant invoices (Direct Application and Company Application): days after the course end date. */
export const GRANT_DUE_DAYS_AFTER_COURSE_END = 60;
/** Enhanced SFEC invoice (Company Application): days after the course end date. */
export const SFEC_DUE_DAYS_AFTER_COURSE_END = 30;
/** Direct Application SkillsFuture Credit invoice: days after the course end date. */
export const DA_SFC_DUE_DAYS_AFTER_COURSE_END = 30;

const YMD_PREFIX = /^(\d{4})-(\d{2})-(\d{2})/;

/**
 * Adds days to a calendar date written YYYY-MM-DD (a longer ISO timestamp is read by its date part).
 * Calendar arithmetic in UTC, so no daylight saving or server time zone can move it.
 * Throws when the date is missing or not a date: a due date is never guessed.
 */
export function addDaysYmd(date: string | null | undefined, days: number): string {
  const m = YMD_PREFIX.exec(String(date ?? '').trim());
  if (!m) throw new Error(`Invalid date "${String(date ?? '')}" (expected YYYY-MM-DD)`);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Direct Application main tax invoice: the day before the class start date. */
export function daMainDueDate(courseStart: string | null | undefined): string {
  return addDaysYmd(courseStart, -DA_MAIN_DUE_DAYS_BEFORE_START);
}

/** Grant, SFEC and SkillsFuture Credit invoices: the course end date plus the given days. */
export function dueAfterCourseEnd(courseEnd: string | null | undefined, days: number): string {
  return addDaysYmd(courseEnd, days);
}

/**
 * Non-direct (Consolidated Finance) main tax invoice (user rule, 2026-12-24).
 *   - no SkillsFuture Credit line: DueDate = the day before the class start date.
 *   - with a SkillsFuture Credit line: DueDate = the class end date + 30 days.
 */
export const NON_DA_SFC_DUE_DAYS_AFTER_CLASS_END = 30;

export function nonDaMainDueDate(opts: {
  hasSfcLine: boolean;
  classStart: string | null | undefined;
  classEnd: string | null | undefined;
}): string {
  if (opts.hasSfcLine) return dueAfterCourseEnd(opts.classEnd, NON_DA_SFC_DUE_DAYS_AFTER_CLASS_END);
  return daMainDueDate(opts.classStart);
}
