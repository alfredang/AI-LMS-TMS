/**
 * A class change the TMS could not write to Google Calendar after every try (user request, 2027-01-02).
 * The worker tries 4 times over about 21 minutes and then waits for staff. Nobody was told, so 4 classes
 * sat on old or missing events. Pure: no database.
 */
import { calendarReasonText } from './applicantGuestRule';
import { escapeHtml } from '../orderIntake/orderIntakeRule';

/** The worker's tries before a change waits for staff (googleCalendarWriter.ts reads attempts < 4). */
export const CALENDAR_MAX_ATTEMPTS = 4;

export interface StuckCalendarUpdate {
  key: string;
  courseRunId: string | null;
  courseTitle: string | null;
  /** YYYY-MM-DD */
  startDate: string | null;
  reason: string | null;
}

export const stuckCalendarKey = (key: string) => `calendar_update:${key}`;

/** Each class is in the email at most once a day. A preview always lists every class. */
export function stuckUpdatesToSend(open: StuckCalendarUpdate[], sentToday: string[], all = false) {
  return all ? open : open.filter(item => !sentToday.includes(stuckCalendarKey(item.key)));
}

export const stuckCalendarSummary = (count: number) => `${count} class${count === 1 ? '' : 'es'}`;

/** The reason in words staff can act on, starting with a capital. */
export function calendarFailureText(reason?: string | null): string {
  const text = calendarReasonText(reason) || 'Google Calendar did not accept the change';
  return text[0].toUpperCase() + text.slice(1).replace(/\.$/, '');
}

const day = (iso: string) => new Date(`${iso}T00:00:00Z`)
  .toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export function stuckCalendarItemsHtml(items: StuckCalendarUpdate[]): string {
  const cell = 'style="border:1px solid #e5e7eb;padding:6px 10px;text-align:left;"';
  return `<table style="border-collapse:collapse;font-size:13px;"><tr>${['Course Run ID', 'Course', 'Starts', 'Reason']
    .map(h => `<th ${cell}>${h}</th>`).join('')}</tr>${items.map(i => `<tr>${[
    i.courseRunId || 'Not known yet', i.courseTitle || 'Website booking', i.startDate ? day(i.startDate) : '', calendarFailureText(i.reason),
  ].map(v => `<td ${cell}>${escapeHtml(v)}</td>`).join('')}</tr>`).join('')}</table>`;
}

/** How a class's last Google Calendar update went, for its Admin Calendar popup. */
export type CalendarCheckState =
  | { state: 'ok'; checkedAt: string }
  | { state: 'waiting'; detail?: string }
  | { state: 'failed'; detail: string }
  | { state: 'never' };

export interface CalendarCheckRow { attempts: number | null; last_result: string | null; applied_at: Date | null; checked: boolean }

export function calendarCheckState(row: CalendarCheckRow): CalendarCheckState {
  if (row.attempts !== null && row.attempts >= CALENDAR_MAX_ATTEMPTS) return { state: 'failed', detail: calendarFailureText(row.last_result) };
  if (row.attempts !== null) return { state: 'waiting', ...(row.last_result ? { detail: calendarFailureText(row.last_result) } : {}) };
  return row.applied_at && row.checked ? { state: 'ok', checkedAt: new Date(row.applied_at).toISOString() } : { state: 'never' };
}
