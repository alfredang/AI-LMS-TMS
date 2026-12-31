import { flushCalendarStatus } from './googleCalendarWriter';
import { runCalendarMeet } from './meetLink';
import { readRunGuests } from './runAttendees';

export interface ConfirmTrainerCalendarResult {
  status: 'ok' | 'skipped';
  reason?: string;
  eventsFound: number;
  trainerAddedTo: number;
  descriptionsStamped: number;
  meetLink: string | null;
}

export async function confirmTrainerOnCalendar(
  courseRunUuid: string,
  trainerEmail: string
): Promise<ConfirmTrainerCalendarResult> {
  // A trainer acceptance can trigger a database confirmation. Deliver it once, then verify.
  const report = await flushCalendarStatus(courseRunUuid);
  const live = await readRunGuests(courseRunUuid).catch(() => null);
  const email = trainerEmail.trim().toLowerCase();
  const count = live?.events.filter(event => event.emails.includes(email)).length || 0;
  const verified = !!live?.days.length && live.days.every(day =>
    live.events.some(event => event.date === day && event.emails.includes(email)));
  const meeting = verified ? await runCalendarMeet(courseRunUuid) : null;
  return { status: verified ? 'ok' : 'skipped', eventsFound: live?.events.length || 0, descriptionsStamped: 0,
    trainerAddedTo: verified ? count : 0, meetLink: meeting?.meetLink || null,
    reason: verified ? undefined : report.reason || 'Google Calendar follows saved Admin Calendar changes.' };
}
