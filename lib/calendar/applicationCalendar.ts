import { readRunGuests } from './runAttendees';
import pool from '../db';
import { learnerMovedAwayFromRun } from './learnerRunGuard';
import { classMemberSql } from '../enrolment/classMembership';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { daCalendarWait, missingGuestDays } from './applicantGuestRule';

/** Application readiness is independent of permission to write a Google event. */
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

/** Legacy application callers can verify an existing guest. Roster delivery belongs to the shared watcher. */
export async function applicationCalendar(_source: 'da' | 'ca' | 'native', email: string, runId: string, action: 'add' | 'remove',
  _options: { throwOnError?: boolean; allowDisabled?: boolean } = {}): Promise<ApplicationCalendarResult> {
  const idle = { totalSessions: 0, changed: 0, reason: 'Google Calendar follows saved Admin Calendar changes.' };
  if (action !== 'add' || !email || !runId) return idle;
  const live = await readRunGuests(runId).catch(() => null);
  if (!live?.days.length || missingGuestDays(live.days, live.events, [email]).length) return idle;
  return { totalSessions: live.days.length, changed: live.days.length };
}

/** Closing an application does not authorize an edit to a provisional Google event. */
export async function removePendingApplicationGuest(_eventId: string, _courseCode: string, _email: string) {}
