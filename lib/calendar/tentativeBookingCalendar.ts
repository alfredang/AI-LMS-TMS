import pool from '../db';
import { formatClassVenue, getTenantDefaultClassVenue } from '../class/classVenue';
import { RUN_COURSE_CODE_SQL } from '../courseCode';
import { fetchSsgSessions } from '../ssg/syncRunSessions';
import { fillBookedRunSessions } from '../ssg/fillBookedRunSessions';
import type { BasicCalendarClass, BasicSession } from './basicClassCalendar';
import { pendingFundedCalendar } from './mmsCalendarResolution';
import { ssgCalendarSessions } from './ssgCalendarSchedule';
import { ensureClassCalendarEvent, storeClassMeetIfMissing, syncExistingCalendarCourseInfo } from './ensureClassCalendarEvent';
import { ensureMeetAutoRecording } from './meetRecording';

interface BookingRun {
  id: string; course_run_id: string; course_code: string; title: string;
  start_date: string; end_date: string; class_type: string;
  bookings: { id: string; email: string }[];
}

export function tentativeEvent(run: BookingRun, live: unknown, venue: string): BasicCalendarClass {
  const attendees = [...new Set(run.bookings.map(b => b.email.trim().toLowerCase()))];
  const booking = pendingFundedCalendar({
    courseCode: run.course_code, title: run.title, startDate: run.start_date, endDate: run.end_date, email: attendees[0],
  });
  const mode = run.class_type === 'Virtual' || run.class_type === 'Hybrid' ? run.class_type : 'Physical';
  let days: BasicSession[] = [];
  try { days = ssgCalendarSessions(live, mode, venue); } catch { /* Retain the booking span. */ }
  const base = { ...booking, attendees, lmsRunId: run.id, tentativeBooking: true };
  if (days[0]?.date !== run.start_date) {
    return { ...base, sessions: booking.sessions.map(s => ({ ...s, mode, venue })) };
  }
  return { ...base, courseRunId: run.course_run_id, sessions: days, usesSsgSchedule: true,
    canUpdateBasicFields: true, warnings: [] };
}

const review = 'Google Calendar could not verify all booking contacts. Check the class in Admin Calendar.';
const meetReview = 'The booking is on Google Calendar. Check the Meet link in Upcoming Classes.';

// Run only after the staff booking commits. A replay always uses the saved addresses, never the retry body.
export async function syncTentativeBookingCalendar(runUuid: string, liveSessions?: Parameters<typeof fillBookedRunSessions>[2]): Promise<string | undefined> {
  let warning = review;
  try {
    const { rows: [run] } = await pool.query(`
      SELECT cr.id, cr.course_run_id, ${RUN_COURSE_CODE_SQL} AS course_code, c.title, cr.class_type,
        cr.start_date::text, cr.end_date::text, cr.venue_block, cr.venue_street, cr.venue_building,
        cr.venue_floor, cr.venue_unit, cr.venue_postal_code,
        (SELECT json_agg(json_build_object('id', b.id, 'email', b.contact_email) ORDER BY b.created_at, b.id)
          FROM tentative_class_booking b WHERE b.course_run_uuid = cr.id) AS bookings
      FROM course_run cr JOIN course c ON c.id = cr.course_id
      WHERE cr.id = $1 AND cr.is_deleted IS NOT TRUE AND cr.class_status IS DISTINCT FROM 'Cancelled'
        AND cr.end_date >= (now() AT TIME ZONE 'Asia/Singapore')::date`, [runUuid]);
    if (!run?.bookings?.length || !/^TGS-\d+$/.test(run.course_code) || !/^\d+$/.test(run.course_run_id)) return review;

    if (!liveSessions) {
      const result = await fetchSsgSessions(run.course_run_id, run.course_code).catch(() => null);
      liveSessions = result?.ok ? result.sessions : [];
    }
    const input = tentativeEvent(run, liveSessions, formatClassVenue(run, await getTenantDefaultClassVenue()));
    const notes: string[] = [];
    if (input.usesSsgSchedule) {
      await fillBookedRunSessions(pool, runUuid, liveSessions, 'tentative').catch(() =>
        notes.push('Check the saved session times in Admin Calendar.'));
    } else {
      notes.push('SSG session times are unavailable. The booking uses one provisional all-day span.');
    }

    const applied = await ensureClassCalendarEvent(input);
    if (applied.status !== 'ok' || applied.errors || applied.reviews || applied.eventIds?.length !== input.sessions.length) {
      return [...notes, applied.reason === 'calendar sync disabled' ? 'Google Calendar sync is disabled.' : review].join(' ');
    }
    warning = meetReview;
    const reviewDetails = applied.warnings?.some(reason => reason.includes('review') || reason.includes('consolidation'));
    let recordingChecked = false;
    if (applied.meetLink) await storeClassMeetIfMissing(runUuid, applied.meetLink);
    if (input.usesSsgSchedule) {
      const info = await syncExistingCalendarCourseInfo({ courseRunId: runUuid });
      if (info.status === 'skipped' || info.scanned < input.sessions.length || info.errors || info.conflicts || info.skipped) notes.push(meetReview);
      recordingChecked = info.details?.some(item => ['on', 'turned_on'].includes(item.autoRecordingStatus || ''));
    }
    const { rows: [saved] } = await pool.query('SELECT virtual_meeting_link AS link FROM course_run WHERE id = $1', [runUuid]);
    if (!saved?.link || (applied.meetLink && saved.link !== applied.meetLink)) {
      if (!notes.includes(meetReview)) notes.push(meetReview);
    } else if (!notes.length) {
      // A concurrent booking that was not in this snapshot still needs its own invitation.
      await pool.query('UPDATE tentative_class_booking SET calendar_pending = false WHERE id = ANY($1::uuid[]) AND calendar_pending',
        [run.bookings.map((b: { id: string }) => b.id)]);
    }
    // Manual review and recording warnings do not put completed invitations back in the retry queue.
    if (reviewDetails) notes.push('Check the existing event details in Google Calendar.');
    if (applied.meetLink && !recordingChecked) {
      const recording = await ensureMeetAutoRecording(applied.meetLink);
      if (!['on','turned_on'].includes(recording.status)) notes.push('Check Meet auto-recording.');
    }
    return notes.join(' ') || undefined;
  } catch (error) {
    console.warn('[tentative-calendar]', runUuid, error instanceof Error ? error.name : 'sync failed');
    return warning;
  }
}
