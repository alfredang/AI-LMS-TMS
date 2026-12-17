import pool from '../db';
import { learnerMovedAwayFromRun } from './learnerRunGuard';
import { loadBasicLmsClass, ensureMmsCalendarSchema } from './basicCalendarRuntime';
import { ensureClassCalendarEvent, syncExistingCalendarCourseInfo } from './ensureClassCalendarEvent';
import { classMemberSql } from '../enrolment/classMembership';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { calendarWritesAllowed } from './calendarGuard';
import { getCalendarClient } from './calendarClient';
import { readCalendarCourseInfo } from './courseInfoDescription';

/**
 * Direct Applications: SSG enrolment -> grant -> learner placed in the TMS class -> the class's
 * Google event (CLAUDE.md, "Direct Applications"; the Workflow Guides chart). Nothing is written to
 * Google Calendar for an application before then, and never an event of its own: a learner waiting
 * for an NRIC, or refused by SSG, is not on any event. A class missing from the TMS or a learner
 * missing from its event is escalated (class_missing / not_on_calendar), not worked around.
 */
export type DaCalendarWait = 'not_enrolled' | 'class_not_in_tms' | 'not_placed';
export function daCalendarWait(state: { enrolmentId?: string | null; classUuid?: string | null; placed?: boolean }): DaCalendarWait | null {
  if (!String(state.enrolmentId ?? '').trim()) return 'not_enrolled';
  if (!String(state.classUuid ?? '').trim()) return 'class_not_in_tms';
  if (!state.placed) return 'not_placed';
  return null;
}

/** Reads (never writes) whether a Direct Application may go on its class's Google event now. */
export async function daCalendarReadiness(applicationRowId: string, classUuid?: string | null) {
  const { rows: [da] } = await pool.query(`SELECT enrolment_id, course_run_id, trainee_email FROM da_application WHERE id = $1`, [applicationRowId]);
  const email = String(da?.trainee_email || '').trim();
  const enrolmentId = String(da?.enrolment_id || '').trim();
  let classId = String(classUuid || '').trim() || null;
  if (!classId && da?.course_run_id) {
    classId = (await pool.query<{ id: string }>(`SELECT cr.id FROM course_run cr
      WHERE (cr.course_run_id = $1 OR cr.id::text = $1) AND cr.is_deleted IS NOT TRUE
        AND COALESCE(cr.class_status::text, '') <> 'Cancelled' LIMIT 1`, [String(da.course_run_id)])).rows[0]?.id || null;
  }
  let placed = false;
  if (enrolmentId && classId && email) {
    await ensureClassMembershipTables();
    placed = !!(await pool.query(`SELECT 1 FROM enrollment e LEFT JOIN app_user u ON u.id = e.user_id
      WHERE e.course_run_id::text = $1 AND ${classMemberSql('e')}
        AND (LOWER(TRIM(e.email)) = LOWER($2) OR LOWER(u.email) = LOWER($2) OR e.enrolment_id = $3) LIMIT 1`,
    [classId, email, enrolmentId])).rowCount;
  }
  return { wait: daCalendarWait({ enrolmentId, classUuid: classId, placed }), classUuid: classId, email, enrolmentId };
}

/** DA/CA only authorize participation here; class-event creation has one implementation. */
export async function applicationCalendar(source: 'da' | 'ca' | 'native', email: string, runId: string, action: 'add' | 'remove',
  options: { throwOnError?: boolean; allowDisabled?: boolean } = {}) {
  const result: { totalSessions: number; changed: number } = { totalSessions: 0, changed: 0 };
  if (!calendarWritesAllowed()) {
    if (options.throwOnError && !options.allowDisabled) throw new Error('Calendar removal deferred: writes disabled');
    return result;
  }
  if (!email || !runId) return result;
  try {
    // Only a class in the TMS has a Google event; a Direct Application never gets a provisional one.
    const run = await loadBasicLmsClass(runId);
    if (!run) {
      if (options.throwOnError) throw new Error('Course mapping required for Calendar reconciliation');
      return result;
    }
    if (action === 'add') {
      const table = source === 'da' ? 'da_application' : 'company_application';
      if (source !== 'native') {
        const active = (await pool.query(`SELECT 1 FROM ${table} WHERE lower(trainee_email)=lower($1)
          AND course_run_id IN ($2,$3) AND ${source === 'da'
            // Enrolled first (SSG enrolment ID, or staff's manual enrolment), then the calendar.
            ? "(lower(application_status)='confirm application' OR lower(application_status) LIKE 'confirmed%') AND NULLIF(btrim(enrolment_id),'') IS NOT NULL"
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

/** Remove a cancelled booking from a provisional event recorded at intake before 2026-12-18
 *  (no new provisional events are made; kept so the cancellation of an older one still works). */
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
