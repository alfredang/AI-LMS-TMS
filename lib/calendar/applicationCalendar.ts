import pool from '../db';
import { learnerMovedAwayFromRun } from './learnerRunGuard';
import { loadBasicLmsClass, ensureMmsCalendarSchema } from './basicCalendarRuntime';
import { ensureClassCalendarEvent, syncExistingCalendarCourseInfo } from './ensureClassCalendarEvent';
import { classMemberSql } from '../enrolment/classMembership';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { calendarWritesAllowed } from './calendarGuard';
import { getCalendarClient } from './calendarClient';
import { readCalendarCourseInfo } from './courseInfoDescription';
import { patchRunAttendee } from './runAttendees';
import { daCalendarWait, guestMissingMessage } from './applicantGuestRule';

/**
 * Direct Applications (user rule, 2026-12-21): the learner of a confirmed application is always on the
 * class's Google event, whatever the outcome of the SSG enrolment, the grant or the invoice; only a
 * class that is not in the TMS, staff taking the learner off, or a move to another class keeps them off
 * (`daCalendarWait` in applicantGuestRule.ts). Never an event of its own: the class's event only.
 */
export { daCalendarWait, type DaCalendarWait } from './applicantGuestRule';

/** The words of a calendar error that is not an Error object: Google's own message, else the value itself. */
export function calendarErrorText(error: unknown): string {
  const e = error as { message?: unknown; response?: { data?: { error?: { message?: unknown } | string; error_description?: unknown } } } | null;
  const google = e?.response?.data?.error;
  const detail = (typeof google === 'object' && google?.message) || e?.response?.data?.error_description || e?.message
    || (typeof error === 'string' ? error : '') || (() => { try { return JSON.stringify(error) ?? ''; } catch { return ''; } })();
  const text = String(detail || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return text ? `Calendar: ${text}` : 'Calendar participation requires reconciliation (no detail was given)';
}

const learnerEmailsSql = (alias: string) => `ARRAY_REMOVE(ARRAY[LOWER(BTRIM(${alias}.email)), LOWER(BTRIM(${alias}.secondary_email))]
  || ARRAY(SELECT LOWER(BTRIM(x)) FROM unnest(COALESCE(${alias}.additional_emails, '{}')) x), NULL)`;

/** Reads (never writes) whether a Direct Application's learner may go on its class's Google event now. */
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
  let takenOff = false;
  let movedAway = false;
  let emails = email ? [email.toLowerCase()] : [];
  if (classId && email) {
    await ensureClassMembershipTables();
    const { rows: mine } = await pool.query<{ member: boolean; emails: string[] | null }>(`SELECT ${classMemberSql('e')} AS member,
        CASE WHEN u.id IS NULL THEN NULL ELSE ${learnerEmailsSql('u')} END AS emails
      FROM enrollment e LEFT JOIN app_user u ON u.id = e.user_id
      WHERE e.course_run_id::text = $1
        AND (LOWER(BTRIM(e.email)) = LOWER($2) OR (u.id IS NOT NULL AND LOWER($2) = ANY(${learnerEmailsSql('u')}))
          OR ($3 <> '' AND $3 <> 'MANUAL' AND e.enrolment_id = $3))`, [classId, email, enrolmentId]);
    emails = [...new Set([...emails, ...mine.flatMap((row) => row.emails || [])])];
    // On the class's list and taken off it by staff; a learner with no row yet is simply not placed yet.
    takenOff = mine.length > 0 && !mine.some((row) => row.member);
    movedAway = await learnerMovedAwayFromRun(classId, email);
  }
  return { wait: daCalendarWait({ classUuid: classId, takenOff, movedAway }), classUuid: classId, email, emails, enrolmentId };
}

export interface ApplicationCalendarResult { totalSessions: number; changed: number; reason?: string }

/** DA/CA only authorize participation here; class-event creation has one implementation. */
export async function applicationCalendar(source: 'da' | 'ca' | 'native', email: string, runId: string, action: 'add' | 'remove',
  options: { throwOnError?: boolean; allowDisabled?: boolean } = {}): Promise<ApplicationCalendarResult> {
  const result: ApplicationCalendarResult = { totalSessions: 0, changed: 0 };
  if (!calendarWritesAllowed()) {
    if (options.throwOnError && !options.allowDisabled) throw new Error(`Calendar ${action === 'add' ? 'addition' : 'removal'} deferred: writes disabled`);
    return result;
  }
  if (!email || !runId) return result;
  const guest = email.trim().toLowerCase();
  try {
    // Only a class in the TMS has a Google event; a Direct Application never gets a provisional one.
    // A deleted or cancelled class keeps its Google event, so a learner can still be taken OFF it (user rule,
    // 2026-12-22); nothing is ever added to one. Until 2026-12-23 a deleted class threw "not in the TMS" on every run.
    const { rows: [target] } = await pool.query<{ id: string; course_run_id: string | null; cancelled: boolean }>(`SELECT cr.id, cr.course_run_id,
        (COALESCE(cr.class_status::text, '') = 'Cancelled' OR cr.is_deleted IS TRUE) AS cancelled
      FROM course_run cr WHERE (cr.id::text = $1 OR cr.course_run_id = $1)
        AND (cr.is_deleted IS NOT TRUE OR $2 = 'remove') ORDER BY cr.is_deleted IS TRUE, cr.id LIMIT 1`, [runId, action]);
    if (!target || (action === 'add' && target.cancelled)) {
      // Nothing of the TMS's is on Google Calendar for a class it never had.
      if (options.throwOnError && !(action === 'remove' && options.allowDisabled)) throw new Error('The class is not in the TMS');
      return result;
    }
    if (action === 'add') {
      const table = source === 'da' ? 'da_application' : 'company_application';
      if (source !== 'native') {
        const active = (await pool.query(`SELECT 1 FROM ${table} WHERE lower(trainee_email)=lower($1)
          AND course_run_id IN ($2,$3) AND ${source === 'da'
            // Confirmed on TPGateway is enough: the calendar never waits for the enrolment, grant or invoice.
            ? "(lower(application_status)='confirm application' OR lower(application_status) LIKE 'confirmed%')"
            : "NULLIF(btrim(enrolment_id),'') IS NOT NULL AND ca_cancelled_at IS NULL AND lower(COALESCE(enrolment_status,'')) NOT IN ('cancelled','withdrawn','admin removed','rejected')"} LIMIT 1`, [email, target.id, target.course_run_id || runId])).rowCount;
        if (!active) return result;
      }
      if (await learnerMovedAwayFromRun(target.id, email)) return result;
    } else {
      await ensureClassMembershipTables();
      const independent = (await pool.query(`SELECT 1 FROM enrollment e JOIN app_user u ON u.id=e.user_id
        WHERE e.course_run_id=$1 AND lower(u.email)=lower($2) AND ${classMemberSql('e')} LIMIT 1`, [target.id,email])).rowCount;
      if (independent) return result;
      await ensureMmsCalendarSchema();
      const website = (await pool.query(`SELECT 1 FROM mms_calendar_receipt WHERE state='applied'
        AND result->>'lmsRunId'=$1 AND receipt->>'sourceStatus'='Received' AND lower(receipt#>>'{person,email}')=lower($2) LIMIT 1`, [target.id,email])).rowCount;
      if (website) return result;
    }

    // 1. The class's event through the one event writer (creates it when missing; a cancelled class has none to build).
    const reasons: string[] = [];
    let done = false;
    if (!target.cancelled) {
      try {
        const run = await loadBasicLmsClass(target.id);
        if (run) {
          result.totalSessions = run.sessions.length;
          if (action === 'add') run.attendees = [guest]; else run.removeAttendees = [guest];
          const applied = await ensureClassCalendarEvent(run);
          reasons.push(...(applied.reasons || []), ...(applied.reason ? [applied.reason] : []));
          const clean = applied.status === 'ok' && !applied.errors && !applied.reviews;
          const events = applied.eventIds?.length || 0;
          done = clean && (action === 'remove' || events >= run.sessions.length);
          if (done) result.changed = action === 'add' ? events : (applied as typeof applied & { attendeesRemoved?: number }).attendeesRemoved || 0;
        }
      } catch (error) { reasons.push(error instanceof Error ? error.message : 'class_event_failed'); }
    }

    // 2. The writer leaves an event alone when staff changed it by hand, or when SSG cannot be read. The
    //    learner still goes on (or comes off) the class's own events: only the guest list is touched.
    if (!done) {
      const patched = await patchRunAttendee(target.id, guest, action, { ownEventsOnly: true });
      if (action === 'add') {
        if (!patched.missingDays.length && patched.onDays.length) result.changed = patched.onDays.length;
        else result.reason = guestMissingMessage({ days: patched.missingDays, reasons, error: patched.reason });
      } else {
        result.changed = patched.changed;
        // No event left is nothing left to remove.
        if ((patched.status !== 'ok' && !patched.noEvents) || (patched.status === 'ok' && patched.onDays.length)) {
          result.reason = `The learner could not be taken off the class's Google Calendar event${patched.reason ? ` (${patched.reason})` : ''}.`;
        }
      }
      result.totalSessions ||= patched.onDays.length + patched.missingDays.length;
    }
    if (result.reason && options.throwOnError) throw new Error(result.reason);
    if (action === 'add' && result.changed) {
      await syncExistingCalendarCourseInfo({ courseRunId: target.id })
        .catch((error) => console.warn('[application-calendar] course details not refreshed:', error instanceof Error ? error.message : error));
    }
  } catch (error) {
    // A thrown value that is not an Error used to become a generic message that hid its cause. Name the cause instead.
    if (options.throwOnError) throw error instanceof Error ? error : new Error(calendarErrorText(error));
    result.reason = error instanceof Error ? error.message : 'Calendar participation requires reconciliation';
  }
  if (result.reason) console.warn('[application-calendar] class', runId, action, '-', result.reason);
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
