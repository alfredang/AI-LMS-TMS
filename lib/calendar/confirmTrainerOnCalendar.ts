import type { calendar_v3 } from 'googleapis';
import pool from '../db';
import { getCalendarClient } from './calendarClient';
import { ensureClassCalendarEvent, stampCalendarCourseInfo, syncExistingCalendarCourseInfo } from './ensureClassCalendarEvent';
import { collectRunCalendarEvents, storeRunMeetLink } from './meetLink';
import { RUN_COURSE_CODE_SQL } from '../courseCode';
import { enrichCalendarCourseDescription } from './courseInfoDescription';

/**
 * Everything Google-Calendar-side that must happen when a trainer ACCEPTS an
 * invitation and the class flips to Confirmed:
 *
 *   1. Make sure the class's calendar events exist (one per session date) —
 *      creates/adopts via ensureClassCalendarEvent, so a class whose event was
 *      never created still ends up on the calendar instead of being skipped.
 *   2. Stamp "Course Run ID: <ssg id>" into each event's description when
 *      missing, so every event is exactly attributable to its run.
 *   3. Add the trainer as an attendee with sendUpdates:'all' — the trainer
 *      receives a REAL Google Calendar invitation email they can RSVP to
 *      (learner adds elsewhere stay silent; this is the one deliberate invite).
 *   4. Reuse the existing course-information refresh to ensure each verified
 *      event has a Meet, regardless of class mode, and update its LMS footer.
 *      Store the run's canonical Meet only from its own Calendar events.
 *
 * Never throws — returns a summary; callers log it. Safe to re-run (idempotent:
 * existing attendee/description/meet-link states are checked first).
 */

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
  const out: ConfirmTrainerCalendarResult = {
    status: 'ok', eventsFound: 0, trainerAddedTo: 0, descriptionsStamped: 0, meetLink: null,
  };

  const client = await getCalendarClient();
  if (!client) return { ...out, status: 'skipped', reason: 'calendar sync disabled' };
  const { calendar, calendarId } = client;

  const runRes = await pool.query(
    `SELECT cr.id, cr.course_run_id, c.title, ${RUN_COURSE_CODE_SQL} AS course_code,
            array_remove(ARRAY[c.course_code,c.new_course_code] || ARRAY(SELECT h.code FROM course_code_history h WHERE h.course_id=c.id),NULL) AS course_code_aliases
       FROM course_run cr JOIN course c ON c.id = cr.course_id
      WHERE cr.id = $1 LIMIT 1`,
    [courseRunUuid]
  );
  const run = runRes.rows[0];
  if (!run) return { ...out, status: 'skipped', reason: 'course run not found' };

  // 1) Make the events exist (create/adopt, durable per-date mapping).
  try {
    const ensure = await ensureClassCalendarEvent(run.id);
    console.log(
      `📅 [confirmTrainerOnCalendar] ensure events for run=${run.course_run_id}: ` +
      `created=${ensure.created} adopted=${ensure.adopted} kept=${ensure.kept} errors=${ensure.errors}`
    );
  } catch (e) {
    console.error(`❌ [confirmTrainerOnCalendar] ensureClassCalendarEvent failed:`, e);
  }

  // Share the scheduled helper's identity checks, run lock, conditional Meet
  // request, asynchronous readback, auto-recording and description timestamp.
  try {
    const refreshed = await syncExistingCalendarCourseInfo({ courseRunId: run.id });
    out.descriptionsStamped += refreshed.updated;
    console.log('[confirmTrainerOnCalendar] course info:', JSON.stringify(refreshed));
  } catch (e) {
    console.warn('[confirmTrainerOnCalendar] course information refresh failed:', e instanceof Error ? e.message : e);
  }

  const mapped = await pool.query<{ google_event_id: string; event_date: string }>(
    `SELECT google_event_id, event_date::text AS event_date
       FROM course_run_calendar_event
      WHERE course_run_id = $1
      ORDER BY event_date ASC`,
    [run.id]
  );
  if (mapped.rows.length === 0) {
    return { ...out, status: 'skipped', reason: 'no calendar events mapped for this run' };
  }
  out.eventsFound = mapped.rows.length;

  const emailLower = trainerEmail.trim().toLowerCase();
  const runIdStr = String(run.course_run_id || '');
  // The calendar event is the source of truth for the Meet link (learners'
  // confirmation emails go out from the invite). Read it back from the run's own
  // events first and store it on the run. The shared helper above is the only
  // Meet-creation path; a failed refresh must not fall back to another creator.
  let meetLink: string | null = null;
  try {
    const own = await collectRunCalendarEvents(calendar, calendarId, { id: run.id, course_run_id: run.course_run_id });
    if (own.meetLink) {
      meetLink = own.meetLink;
      if (await storeRunMeetLink(run.id, meetLink)) {
        console.log(`📹 [confirmTrainerOnCalendar] run=${runIdStr}: stored Meet link from calendar event: ${meetLink}`);
      }
    }
  } catch (e) {
    console.warn(`⚠️ [confirmTrainerOnCalendar] could not read Meet link from calendar for run=${runIdStr}:`, e instanceof Error ? e.message : e);
  }

  for (let i = 0; i < mapped.rows.length; i++) {
    const eventId = mapped.rows[i].google_event_id;
    try {
      const evt: calendar_v3.Schema$Event | null =
        await calendar.events.get({ calendarId, eventId }).then(r => r.data).catch(() => null);
      if (!evt || evt.status === 'cancelled') continue;

      // 2) Reuse the same missing-field and timestamp rules as the scheduled job.
      const courseInfo = {
        title: run.title, courseCode: run.course_code, courseRunId: runIdStr, courseCodeAliases: run.course_code_aliases,
      };
      if (enrichCalendarCourseDescription(evt.description, courseInfo).status === 'updated') {
        const descriptionUpdate = await stampCalendarCourseInfo(calendar, calendarId, eventId, courseInfo);
        if (descriptionUpdate.status === 'updated') {
          evt.description = descriptionUpdate.description;
          out.descriptionsStamped++;
        }
      }

      // 3) Trainer as attendee — with a real Google Calendar invite email.
      const attendees = evt.attendees || [];
      if (!attendees.some(a => (a.email || '').toLowerCase() === emailLower)) {
        await calendar.events.patch({
          calendarId, eventId,
          requestBody: {
            attendees: [...attendees, { email: trainerEmail, responseStatus: 'needsAction' }],
          },
          // The ONLY calendar write that notifies (user rule, 2026-12-14: learners are never
          // notified). The patch changes nothing but the guest list, so Google emails just the
          // newly added trainer; never add another field to this request.
          // 'all' so the TRAINER receives the Google Calendar invitation email
          // and can accept the RSVP (the confirmation email asks them to).
          sendUpdates: 'all',
        });
      }
      out.trainerAddedTo++;
    } catch (e) {
      console.error(`❌ [confirmTrainerOnCalendar] event ${eventId} failed:`, e);
    }
  }

  out.meetLink = meetLink;

  if (out.trainerAddedTo > 0) {
    await pool.query(
      `UPDATE course_run SET trainer_in_calendar = true, updated_at = NOW() WHERE id = $1`,
      [run.id]
    ).catch(() => { /* column may not exist on older tenants */ });
  }

  return out;
}
