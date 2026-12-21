/**
 * A confirmed Direct Application's learner is always on the class's Google Calendar event, whatever
 * the outcome of the SSG enrolment, the grant or the invoice (user rule, 2026-12-21). Pure (no
 * database, no Google): lib/calendar/applicationCalendar.ts writes, lib/directApplicationAutomation.ts
 * checks every upcoming application against the live guest lists, tests/application-calendar-da-order.test.ts.
 *
 * Only three things keep the learner off: the class is not in the TMS (or is cancelled), staff took
 * the learner off the class, or the learner moved to another class of the course.
 */
export type DaCalendarWait = 'class_not_in_tms' | 'taken_off_class' | 'moved_to_another_class';
export function daCalendarWait(state: { classUuid?: string | null; takenOff?: boolean; movedAway?: boolean }): DaCalendarWait | null {
  if (!String(state.classUuid ?? '').trim()) return 'class_not_in_tms';
  if (state.movedAway) return 'moved_to_another_class';
  if (state.takenOff) return 'taken_off_class';
  return null;
}

export interface RunGuestDay { date: string; emails: string[] }

/**
 * The class days on which none of the learner's emails is a guest. One event of the day is enough: a
 * class can have two events on a day (an older series beside a new one), and that is not a missing learner.
 */
export function missingGuestDays(classDays: string[], events: RunGuestDay[], learnerEmails: string[], today?: string): string[] {
  const mine = new Set(learnerEmails.map((e) => e.trim().toLowerCase()).filter(Boolean));
  return [...new Set(classDays)].filter((d) => !today || d >= today).sort()
    .filter((day) => !events.some((ev) => ev.date === day && ev.emails.some((e) => mine.has(e.trim().toLowerCase()))));
}

/** What the class-event builder reports, in words staff can act on (its codes are not). */
const REASONS: Record<string, string> = {
  mapped_schedule_changed: "the event's time was changed by hand on Google Calendar",
  existing_class_schedule_or_identity_requires_review: 'a similar event on that day does not carry this Course Run ID',
  mapped_identity_conflict: "the event's title or Course Run ID does not match the class",
  mapped_owner_conflict: 'the event belongs to another class',
  other_calendar_writer_owns_event: 'the event belongs to another calendar',
  multiple_calendar_matches: 'more than one event matches the class on that day',
  series_dates_require_review: "the event's days differ from the class's session days",
  ssg_run_start_date_conflict: 'the class start date in the TMS differs from TPGateway',
  ssg_sessions_unavailable: 'TPGateway did not give the class sessions',
  incomplete_guest_inventory: 'Google did not return the full guest list',
};
export const calendarReasonText = (code?: string | null): string => REASONS[String(code || '')] || String(code || '').replace(/_/g, ' ').trim();

const shortDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** One sentence for the alert: which days are missing, and why. */
export function guestMissingMessage(input: { days: string[]; reasons?: string[]; error?: string }): string {
  const days = input.days.map(shortDate).join(', ');
  const why = [...new Set((input.reasons || []).map(calendarReasonText).filter(Boolean))].join('; ');
  const head = days ? `The learner is not on the class's Google Calendar event for ${days}` : "The learner could not be added to the class's Google Calendar event";
  return `${head}${why ? `: ${why}` : ''}${input.error ? ` (${input.error})` : ''}.`;
}
