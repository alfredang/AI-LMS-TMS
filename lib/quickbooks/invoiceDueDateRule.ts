/**
 * Due dates of the company and individual invoices (user rules, 2026-12-24 and 2026-12-26).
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
 * Individual: Direct Application, website order and Consolidated Finance (no Terms selected on any of the three)
 *   - main tax invoice: DueDate = the day before the class start date (class starts 25 Dec 2026 -> due 24 Dec 2026).
 *   - grant invoice: DueDate = course end date + 60 days.
 *   - SkillsFuture Credit invoice: DueDate = course end date + 30 days.
 *
 * Pure: no QuickBooks, no database. Tested in tests/invoice-due-date-rule.test.ts.
 */

/** Company main tax invoice: the QuickBooks Term whose due date QuickBooks works out. */
export const CA_MAIN_TERM_NAME = '30 Days Term';
/** What that Term comes to: days after the invoice date. Used where QuickBooks does not work it out (the daily check, the manual form). */
export const CA_MAIN_DUE_DAYS_AFTER_INVOICE = 30;

/** Direct Application main tax invoice: due this many days before the class start date. */
export const DA_MAIN_DUE_DAYS_BEFORE_START = 1;
/** Grant invoices (Direct Application and Company Application): days after the course end date. */
export const GRANT_DUE_DAYS_AFTER_COURSE_END = 60;
/** Enhanced SFEC invoice (Company Application): days after the course end date. */
export const SFEC_DUE_DAYS_AFTER_COURSE_END = 30;
/** Direct Application SkillsFuture Credit invoice: days after the course end date. */
export const DA_SFC_DUE_DAYS_AFTER_COURSE_END = 30;

const YMD_PREFIX = /^(\d{4})-(\d{2})-(\d{2})/;
/** TPGateway run dates and some stored class dates: YYYYMMDD (e.g. 20261230). */
const COMPACT_YMD = /^(\d{4})(\d{2})(\d{2})$/;
/** Class dates the app stores as text (da_application, company applications): DD-MM-YYYY. */
const DMY_DASHED = /^(\d{2})-(\d{2})-(\d{4})$/;

/**
 * The calendar parts of a course date. Accepts the three forms the app holds it in: YYYY-MM-DD (a longer
 * ISO timestamp is read by its date part), YYYYMMDD (TPGateway) and DD-MM-YYYY (stored text). Anything else
 * (a slash form, an empty value) is refused, because it could be read two ways.
 */
function calendarParts(date: string | null | undefined): [number, number, number] | null {
  const s = String(date ?? '').trim();
  const iso = YMD_PREFIX.exec(s);
  if (iso) return [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  const compact = COMPACT_YMD.exec(s);
  if (compact) return [Number(compact[1]), Number(compact[2]), Number(compact[3])];
  const dmy = DMY_DASHED.exec(s);
  if (dmy) return [Number(dmy[3]), Number(dmy[2]), Number(dmy[1])];
  return null;
}

/**
 * Adds days to a course date (see calendarParts for the forms read). Calendar arithmetic in UTC, so no
 * daylight saving or server time zone can move it. Returns YYYY-MM-DD.
 * Throws when the date is missing or not a date: a due date is never guessed.
 */
export function addDaysYmd(date: string | null | undefined, days: number): string {
  const parts = calendarParts(date);
  if (!parts) throw new Error(`Invalid date "${String(date ?? '')}" (expected YYYY-MM-DD)`);
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * An individual's main tax invoice (Direct Application, website order or Consolidated Finance): the day
 * before the class start date, with or without a SkillsFuture Credit line (user rule, 2026-12-26; it
 * replaces the class end + 30 days of 2026-12-24). The SkillsFuture Credit is due on its own invoice.
 */
export function daMainDueDate(courseStart: string | null | undefined): string {
  return addDaysYmd(courseStart, -DA_MAIN_DUE_DAYS_BEFORE_START);
}

/** Grant, SFEC and SkillsFuture Credit invoices: the course end date plus the given days. */
export function dueAfterCourseEnd(courseEnd: string | null | undefined, days: number): string {
  return addDaysYmd(courseEnd, days);
}

/** The four kinds of invoice the rules are written for. SFEC follows the SkillsFuture Credit rule. */
export type InvoiceKind = 'grant' | 'sfc' | 'individual' | 'company';

/** The user's rule for each kind, in words (chart, form, email). */
export const DUE_DATE_RULE_TEXT: Record<InvoiceKind, string> = {
  company: `${CA_MAIN_DUE_DAYS_AFTER_INVOICE} days after the invoice date`,
  grant: `${GRANT_DUE_DAYS_AFTER_COURSE_END} days after the class end date`,
  sfc: `${DA_SFC_DUE_DAYS_AFTER_COURSE_END} days after the class end date`,
  individual: 'one day before the class start date',
};

/** The date each kind is counted from. */
export const DUE_DATE_BASIS: Record<InvoiceKind, 'invoiceDate' | 'classStart' | 'classEnd'> = {
  company: 'invoiceDate', grant: 'classEnd', sfc: 'classEnd', individual: 'classStart',
};

/** The due date of an invoice of this kind. Throws when the date it is counted from is missing: never guessed. */
export function dueDateFor(kind: InvoiceKind, dates: { invoiceDate?: string | null; classStart?: string | null; classEnd?: string | null }): string {
  switch (kind) {
    case 'company': return addDaysYmd(dates.invoiceDate, CA_MAIN_DUE_DAYS_AFTER_INVOICE);
    case 'grant': return dueAfterCourseEnd(dates.classEnd, GRANT_DUE_DAYS_AFTER_COURSE_END);
    case 'sfc': return dueAfterCourseEnd(dates.classEnd, DA_SFC_DUE_DAYS_AFTER_COURSE_END);
    case 'individual': return daMainDueDate(dates.classStart);
  }
}
