/**
 * Class Reschedule: which class a learner moves to when the request names a date, not a class
 * (user rules, 2026-12-21: "if the reschedule class is a wsq course, the ai-mms must trigger to
 * ai-lms-tms to start the rescheduling flow"; "for the new schedule, check the schedule on
 * storefront website").
 *
 * The website's form lets a learner type the class by hand ("New Start Date: april"). Such a
 * request reaches the TMS with no course run IDs. The new class is then chosen from the dates the
 * storefront sells for the course, never from the TMS's own list of runs (which holds runs the
 * website no longer sells):
 *
 *   an exact date          the storefront class that starts on it;
 *   a month ("april")      the storefront class starting in that month. With more than one, the
 *                          one of the same kind as the class the learner is leaving (weekend
 *                          class to weekend class, weekday class to weekday class);
 *   nothing readable, no class in that month, or still more than one: staff choose.
 *
 * Pure: no database, no network. tests/reschedule-target-rule.test.ts holds the rule.
 */

export interface StorefrontSchedule { raw?: string | null; start: string; end: string; }

export type AskedDate =
  | { kind: 'date'; date: string }
  | { kind: 'month'; year: number; month: number }
  | { kind: 'none' };

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_WORD = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number): string | null => {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
};
const monthOf = (word: string) => MONTHS.indexOf(word.slice(0, 3).toLowerCase()) + 1;
const fullYear = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

/** The first year, from today's, in which the month has not fully passed. */
function yearForMonth(month: number, today: string): number {
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  return month >= m ? y : y + 1;
}

/**
 * What the learner typed as the new start date. Dates are read day first (Singapore). A month
 * with no year is its next occurrence: in December 2026, "april" is April 2027.
 */
export function parseAskedDate(text: unknown, today: string): AskedDate {
  const s = String(text ?? '').trim().toLowerCase();
  if (!s) return { kind: 'none' };
  let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) {
    const date = iso(Number(m[1]), Number(m[2]), Number(m[3]));
    return date ? { kind: 'date', date } : { kind: 'none' };
  }
  m = s.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})\b/);
  if (m) {
    const date = iso(fullYear(m[3]), Number(m[2]), Number(m[1]));
    return date ? { kind: 'date', date } : { kind: 'none' };
  }
  // "12 Apr 2027", "12 April", "12th of April 2027"
  m = s.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+of)?\\s+${MONTH_WORD}\\b\\.?,?\\s*(\\d{4})?`));
  if (m) {
    const month = monthOf(m[2]);
    const date = iso(m[3] ? Number(m[3]) : yearForMonth(month, today), month, Number(m[1]));
    return date ? { kind: 'date', date } : { kind: 'none' };
  }
  // "April 12, 2027", "Apr 12"
  m = s.match(new RegExp(`\\b${MONTH_WORD}\\b\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\d)(?:,?\\s*(\\d{4}))?`));
  if (m && Number(m[2]) <= 31) {
    const month = monthOf(m[1]);
    const date = iso(m[3] ? Number(m[3]) : yearForMonth(month, today), month, Number(m[2]));
    if (date) return { kind: 'date', date };
  }
  // "april", "Apr 2027", "april next year"
  m = s.match(new RegExp(`\\b${MONTH_WORD}\\b\\.?,?\\s*(\\d{4})?`));
  if (m) {
    const month = monthOf(m[1]);
    return { kind: 'month', year: m[2] ? Number(m[2]) : yearForMonth(month, today), month };
  }
  // "04/2027"
  m = s.match(/\b(\d{1,2})[/-](\d{4})\b/);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 12) return { kind: 'month', year: Number(m[2]), month: Number(m[1]) };
  return { kind: 'none' };
}

export type ScheduleKind = 'weekend' | 'weekday';

/**
 * Weekend class (taught on Saturdays or Sundays, usually over several weeks) or weekday class.
 * The storefront's own label says the days ("4/11/17/18/25 Apr 2027 (Sat/Sun)", "12-16 Apr 2027
 * (Mon-Fri)"); without one, a class longer than a week, or one starting on a weekend, is a
 * weekend class.
 */
export function scheduleKind(s: StorefrontSchedule): ScheduleKind {
  const days = String(s.raw ?? '').match(/\(([^)]*)\)\s*$/)?.[1]?.toLowerCase() ?? '';
  if (/sat|sun/.test(days)) return 'weekend';
  if (/mon|tue|wed|thu|fri/.test(days)) return 'weekday';
  const start = new Date(`${s.start}T00:00:00Z`);
  const end = new Date(`${s.end}T00:00:00Z`);
  if ((end.getTime() - start.getTime()) / 86_400_000 > 6) return 'weekend';
  const dow = start.getUTCDay();
  return dow === 0 || dow === 6 ? 'weekend' : 'weekday';
}

export const scheduleLabel = (s: StorefrontSchedule): string => String(s.raw ?? '').trim() || (s.start === s.end ? s.start : `${s.start} to ${s.end}`);

export type SchedulePick =
  | { status: 'picked'; schedule: StorefrontSchedule; why: string }
  | { status: 'staff'; reason: string };

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * The storefront class the learner moves to.
 * `current` is the class the learner is leaving, by its TMS dates.
 */
export function pickSchedule(input: {
  schedules: StorefrontSchedule[]; asked: AskedDate; today: string;
  current: { start: string; end: string | null };
}): SchedulePick {
  const { asked, today, current } = input;
  const open = input.schedules
    .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s.start) && /^\d{4}-\d{2}-\d{2}$/.test(s.end))
    .filter((s) => s.start > today && s.start !== current.start)
    .sort((a, b) => a.start.localeCompare(b.start));
  const openList = open.length ? `The website's dates: ${open.slice(0, 8).map(scheduleLabel).join('; ')}.` : 'The website has no other date for this course.';

  if (asked.kind === 'none') return { status: 'staff', reason: `The new date the learner gave could not be read. ${openList}` };

  if (asked.kind === 'date') {
    const exact = open.filter((s) => s.start === asked.date);
    if (exact.length === 1) return { status: 'picked', schedule: exact[0], why: `the website's class starting ${asked.date}` };
    if (exact.length > 1) return { status: 'staff', reason: `The website has ${exact.length} classes starting ${asked.date}. Choose one.` };
    return { status: 'staff', reason: `The website has no class of this course starting ${asked.date}. ${openList}` };
  }

  const prefix = `${asked.year}-${pad(asked.month)}`;
  const monthName = `${MONTH_NAMES[asked.month - 1]} ${asked.year}`;
  const inMonth = open.filter((s) => s.start.startsWith(prefix));
  if (inMonth.length === 0) return { status: 'staff', reason: `The website has no class of this course starting in ${monthName}. ${openList}` };
  if (inMonth.length === 1) return { status: 'picked', schedule: inMonth[0], why: `the website's only class in ${monthName}` };

  // More than one: the same kind as the class the learner is leaving. The storefront's own entry
  // for that class says its days; without one, its TMS dates do.
  const mine = input.schedules.find((s) => s.start === current.start)
    ?? { start: current.start, end: current.end || current.start };
  const kind = scheduleKind(mine);
  const same = inMonth.filter((s) => scheduleKind(s) === kind);
  if (same.length === 1) return { status: 'picked', schedule: same[0], why: `the website's ${kind} class in ${monthName}, as the class left is a ${kind} class` };
  return { status: 'staff', reason: `The website has ${inMonth.length} classes in ${monthName} (${inMonth.map(scheduleLabel).join('; ')}). Choose one.` };
}
