import pool from '../db';
import { learnerMovedAwayFromRun } from './learnerRunGuard';
import { loadBasicLmsClass, ensureMmsCalendarSchema } from './basicCalendarRuntime';
import { ensureClassCalendarEvent, storeClassMeetIfMissing, syncExistingCalendarCourseInfo } from './ensureClassCalendarEvent';
import { classMemberSql } from '../enrolment/classMembership';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { calendarWritesAllowed } from './calendarGuard';
import { pendingFundedCalendar } from './mmsCalendarResolution';
import { getCalendarClient } from './calendarClient';
import { readCalendarCourseInfo } from './courseInfoDescription';
import { RUN_COURSE_CODE_SQL } from '../courseCode';

type PendingBooking = Omit<Parameters<typeof pendingFundedCalendar>[0], 'email'>;

/** DA/CA only authorize participation here; class-event creation has one implementation. */
export async function applicationCalendar(source: 'da' | 'ca' | 'native', email: string, runId: string, action: 'add' | 'remove',
  options: { throwOnError?: boolean; allowDisabled?: boolean; pendingBooking?: PendingBooking } = {}) {
  const pending = source === 'da' && action === 'add' ? options.pendingBooking : undefined;
  const result: { totalSessions: number; changed: number; pendingEventId?: string } = { totalSessions: 0, changed: 0 };
  if (!calendarWritesAllowed()) {
    if (options.throwOnError && !options.allowDisabled) throw new Error('Calendar removal deferred: writes disabled');
    return result;
  }
  if (!email || !runId && !pending) return result;
  try {
    let run = runId ? await loadBasicLmsClass(runId).catch(error => {
      if (pending && error instanceof Error && error.message.startsWith('ssg_')) return null;
      throw error;
    }) : null;
    if (pending && run && (run.courseCode !== pending.courseCode || run.sessions[0]?.date !== pending.startDate)) run = null;
    if (!run) {
      if (pending) {
        // The scheduled source sync has already checked the application status under its row lock.
        const applied = await ensureClassCalendarEvent(pendingFundedCalendar({ ...pending, email }));
        if (applied.errors || applied.reviews || !applied.eventIds?.length) throw new Error('Provisional Calendar guest verification pending');
        if (runId && applied.meetLink) {
          const match = await pool.query<{ id: string }>(`SELECT cr.id FROM course_run cr JOIN course c ON c.id = cr.course_id
            WHERE (cr.id::text = $1 OR cr.course_run_id = $1) AND cr.start_date::date = $2::date
              AND ${RUN_COURSE_CODE_SQL} = $3 LIMIT 1`, [runId, pending.startDate, pending.courseCode]);
          if (match.rows[0]) await storeClassMeetIfMissing(match.rows[0].id, applied.meetLink);
        }
        return { totalSessions: 1, changed: 1, pendingEventId: applied.eventIds[0] };
      }
      if (options.throwOnError) throw new Error('Course mapping required for Calendar reconciliation');
      return result;
    }
    if (action === 'add') {
      const table = source === 'da' ? 'da_application' : 'company_application';
      if (source !== 'native' && !pending) {
        const active = (await pool.query(`SELECT 1 FROM ${table} WHERE lower(trainee_email)=lower($1)
          AND course_run_id IN ($2,$3) AND ${source === 'da'
            ? "(lower(application_status)='confirm application' OR lower(application_status) LIKE 'confirmed%')"
            : "NULLIF(btrim(enrolment_id),'') IS NOT NULL AND ca_cancelled_at IS NULL AND lower(COALESCE(enrolment_status,'')) NOT IN ('cancelled','withdrawn','admin removed','rejected')"} LIMIT 1`, [email,run.lmsRunId,run.courseRunId || runId])).rowCount;
        if (!active) return result;
      }
      if (await learnerMovedAwayFromRun(run.lmsRunId!, email)) return result;
      run.attendees = [email.trim().toLowerCase()];
    } else {
      await ensureClassMembershipTables();
      const independent = (await pool.query(`SELECT 1 FROM enrollment e JOIN app_user u ON u.id=e.user_id
        WHERE e.course_run_id=$1 AND lower(u.email)=lower($2) AND ${classMemberSql('e')} LIMIT 1`, [run.lmsRunId,email])).rowCount;
      if (independent) return result;
      await ensureMmsCalendarSchema();
      const website = (await pool.query(`SELECT 1 FROM mms_calendar_receipt WHERE state='applied'
        AND result->>'lmsRunId'=$1 AND receipt->>'sourceStatus'='Received' AND lower(receipt#>>'{person,email}')=lower($2) LIMIT 1`, [run.lmsRunId,email])).rowCount;
      if (website) return result;
      run.removeAttendees = [email.trim().toLowerCase()];
    }
    const applied = await ensureClassCalendarEvent(run);
    if (options.throwOnError && (applied.errors || applied.reviews || applied.status === 'skipped' && !options.allowDisabled)) throw new Error('Calendar participation requires reconciliation');
    result.totalSessions = run.sessions.length;
    result.changed = action === 'add' ? applied.eventIds?.length || 0 : (applied as typeof applied & { attendeesRemoved?: number }).attendeesRemoved || 0;
    if (action === 'add') await syncExistingCalendarCourseInfo({ courseRunId: run.lmsRunId });
  } catch {
    if (options.throwOnError) throw new Error('Calendar participation requires reconciliation');
    console.warn('[application-calendar] Class participation requires reconciliation.');
  }
  return result;
}

/** Remove a cancelled booking from the exact provisional event recorded at intake. */
export async function removePendingApplicationGuest(eventId: string, courseCode: string, email: string) {
  const client = await getCalendarClient();
  if (!client) throw new Error('Calendar removal deferred: writes disabled');
  const { calendar, calendarId } = client;
  const target = { calendarId, eventId };
  const event = await calendar.events.get(target).then(response => response.data).catch(error => {
    if ([404, 410].includes(Number(error.response?.status || error.code))) return null;
    throw error;
  });
  if (!event || event.status === 'cancelled') return;
  const codes = readCalendarCourseInfo(event.description || '').courseCode;
  if (!codes.includes(courseCode) || event.recurrence?.length || event.recurringEventId || event.attendeesOmitted) {
    throw new Error('Pending Calendar event requires reconciliation against the verified run');
  }
  const address = email.trim().toLowerCase();
  const isGuest = (guest: { email?: string | null; organizer?: boolean | null; self?: boolean | null }) =>
    guest.email?.toLowerCase() === address && !guest.organizer && !guest.self;
  const guests = event.attendees || [];
  if (!guests.some(isGuest)) return;
  if (!event.etag) throw new Error('Calendar event version is missing');
  await calendar.events.patch({ ...target, sendUpdates: 'none', requestBody: { attendees: guests.filter(guest => !isGuest(guest)) } },
    { headers: { 'If-Match': event.etag } });
  const verified = (await calendar.events.get(target)).data;
  if (verified.attendeesOmitted || verified.attendees?.some(isGuest)) throw new Error('Pending Calendar guest removal could not be verified');
}
