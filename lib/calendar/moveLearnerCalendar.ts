import type { LearnerMove } from '../class/moveClassLearner';
import { pendingFundedCalendar } from './mmsCalendarResolution';
import type { BasicCalendarClass } from './basicClassCalendar';
import type { EnsureResult, AttendeeSyncResult } from './ensureClassCalendarEvent';

interface CalendarServices {
  load: (id: string) => Promise<BasicCalendarClass | null>;
  ensure: (input: BasicCalendarClass, options: { notify: boolean }) => Promise<EnsureResult & {
    reviews?: number; eventIds?: string[]; warnings?: string[]; suppressedSessionKeys?: string[];
  }>;
  store: (id: string, link: string) => Promise<void>;
  guests: (id: string, options: { addOnly: boolean }) => Promise<AttendeeSyncResult>;
  refresh: (options: { courseRunId: string }) => Promise<unknown>;
  patch: (id: string, email: string, op: 'remove', options: { ownEventsOnly: boolean }) =>
    Promise<{ status: string; reason?: string; onDays: string[] }>;
}

/** The TMS move has committed. Secure the destination guest before removing the old one.
 * Never cancel an empty class or remove unrelated attendees as a side effect. */
export async function moveLearnerCalendar(move: LearnerMove, services: CalendarServices): Promise<string[]> {
  const { source, target, email, keepSourceGuest } = move;
  const warnings: string[] = [];
  if (!email) return ['No email is available for Google Calendar. Check the guest list manually.'];
  try {
    let input;
    try {
      input = await services.load(target.id);
    } catch (error) {
      if (!/^TGS-/i.test(target.courseCode) || !(error instanceof Error) ||
          !/^ssg_(sessions_unavailable|session_schedule_requires_review|run_identity_required|run_start_date_conflict)$/.test(error.message)) throw error;
      input = pendingFundedCalendar({ ...target, startDate: target.start, endDate: target.end, email });
      input.lmsRunId = target.id;
      warnings.push('SSG times need verification. Google Calendar uses the provisional booking dates.');
    }
    if (!input) return ['The destination class could not be loaded for Google Calendar.'];
    input.attendees = [email];
    const result = await services.ensure(input, { notify: false });
    if (result.status !== 'ok' || result.errors || result.reviews || !result.eventIds?.length || result.suppressedSessionKeys?.length) {
      return ['Google Calendar could not confirm the new guest. Check both runs. The old invitation was kept.'];
    }
    if (result.warnings?.length && !warnings.length) warnings.push('Check the destination Google Calendar event details.');
    try {
      if (result.meetLink) await services.store(target.id, result.meetLink);
      const guests = await services.guests(target.id, { addOnly: true });
      if (guests.errors || guests.status !== 'ok') warnings.push('Check the remaining guests on the new event.');
      if (!input.registrationFirst) await services.refresh({ courseRunId: target.id });
    } catch {
      warnings.push('The new guest was added. Check the event details and Meet link.');
    }
    if (!keepSourceGuest) {
      const removed = await services.patch(source.id, email, 'remove', { ownEventsOnly: true });
      if (removed.status !== 'ok' || removed.reason || removed.onDays.length)
        warnings.push('Check the original Google Calendar event. Guest removal could not be confirmed.');
    }
  } catch {
    warnings.push('Google Calendar could not finish the update. Check both events.');
  }
  return warnings;
}
