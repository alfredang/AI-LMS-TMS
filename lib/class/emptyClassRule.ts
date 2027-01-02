/**
 * A class with nobody in it on its start date is cancelled (user rule, 2026-12-07).
 *
 * On the day a class starts, a run that has no learner by any route is set to
 * Cancelled, so it leaves the trainer's dashboard and the class lists. "No learner"
 * means all of these are empty:
 *   - class members (`classMemberSql`: enrolments, self-registrations, attendance);
 *   - present marks in the run's sessions;
 *   - self-registration requests not yet turned into an enrolment;
 *   - a pending personal or corporate registration awaiting its form or enrolment;
 *   - confirmed Direct Applications not enrolled on SSG yet (user rule, 2026-12-21);
 *   - SSG/TPGateway enrolments synced for the run (`ssg_enrolment_record`).
 *
 * The cancel is recorded (`class_auto_cancel`). A walk-in who registers or is
 * marked present later puts the class back to its previous status, so a real class
 * is never left Cancelled (a Cancelled class blocks certificates and SOAs). A status
 * set by hand afterwards forgets the record, and the job never touches it again.
 *
 * Pure module (no DB import) so it can be unit-tested; the job is
 * ./autoCancelEmptyClasses.
 */
import { classMemberSql } from '../enrolment/classMembership';

export interface RunPeople {
  classStatus: string | null;
  /** The run starts today (Asia/Singapore). */
  startsToday: boolean;
  /** The job cancelled this run and nobody has changed its status since. */
  autoCancelled: boolean;
  members: number;
  presentMarks: number;
  pendingRequests: number;
  ssgEnrolments: number;
}

export type EmptyClassAction = 'cancel' | 'reinstate' | null;

export function hasPeople(r: RunPeople): boolean {
  return r.members + r.presentMarks + r.pendingRequests + r.ssgEnrolments > 0;
}

export function isCancelled(status: string | null | undefined): boolean {
  return String(status ?? '').trim().toLowerCase() === 'cancelled';
}

export function decideEmptyClassAction(r: RunPeople): EmptyClassAction {
  const cancelled = isCancelled(r.classStatus);
  if (!cancelled && r.startsToday && !hasPeople(r)) return 'cancel';
  if (cancelled && r.autoCancelled && hasPeople(r)) return 'reinstate';
  return null;
}

/** Status a reinstated class goes back to; never back to Cancelled. */
export function reinstateStatus(previous: string | null | undefined): string {
  const p = String(previous ?? '').trim();
  return !p || isCancelled(p) ? 'Confirmed' : p;
}

/** How long after its end an auto-cancelled class can still be put back. */
export const REINSTATE_WINDOW_DAYS = 14;

/** A booking can be waiting for a form before it has a named class member.
 * Protect open runs only. An older order cannot reverse a later cancellation. */
export function pendingRegistrationSql(hasOrders: boolean, hasCompany: boolean): string {
  const checks = [];
  if (hasOrders) checks.push(`EXISTS (SELECT 1 FROM order_intake oi
    WHERE oi.course_run_uuid = cr.id AND oi.cancelled_at IS NULL AND oi.historical_calendar_only IS NOT TRUE
      AND oi.state IN ('received', 'class_pending', 'form_sent', 'form_submitted', 'review'))`);
  if (hasCompany) checks.push(`EXISTS (SELECT 1 FROM company_application ca
    WHERE ca.course_run_id = cr.course_run_id AND ca.ca_cancelled_at IS NULL
      AND ca.auto_enrol_status IN ('pending', 'awaiting_verification'))`);
  return checks.length ? '(' + checks.join(' OR ') + ')' : 'false';
}

/** Today's open runs and recent automatic cancellations with their learner counts. */
export function emptyClassCandidatesSql(hasSsgRecords: boolean, pendingRegistration = 'false', oneRun = false): string {
  const ssgCount = hasSsgRecords
    ? `(SELECT COUNT(*) FROM ssg_enrolment_record s
         WHERE s.course_run_id = cr.course_run_id
           AND LOWER(COALESCE(s.status, '')) NOT IN ('cancelled', 'withdrawn'))::int`
    : '0';
  return `
    WITH today AS (SELECT (NOW() AT TIME ZONE 'Asia/Singapore')::date AS d)
    SELECT cr.id, cr.course_run_id,
           TRIM(COALESCE(c.course_code, '') || ' ' || COALESCE(c.title, '')) AS course,
           cr.class_status, to_char(cr.start_date::date, 'YYYY-MM-DD') AS start_date,
           (cr.start_date::date = today.d) AS starts_today,
           (ac.course_run_id IS NOT NULL AND ac.reinstated_at IS NULL) AS auto_cancelled,
           ac.previous_status,
           (SELECT COUNT(*) FROM enrollment e
             WHERE e.course_run_id = cr.id AND ${classMemberSql('e')})::int AS members,
           (SELECT COUNT(*) FROM course_attendance a
              JOIN course_session s ON s.id = a.session_id
             WHERE s.course_run_id = cr.id AND a.is_present)::int AS present_marks,
           ((SELECT COUNT(*) FROM enrolment_detail_request r
              WHERE r.course_run_uuid = cr.id AND r.status <> 'dismissed')
            + (SELECT COUNT(*) FROM signin_help_request h
              WHERE h.course_run_uuid = cr.id)
            + (SELECT COUNT(*) FROM da_application da
              WHERE da.course_run_id = cr.course_run_id::text AND NULLIF(TRIM(da.enrolment_id), '') IS NULL
                AND (LOWER(TRIM(da.application_status)) = 'confirm application'
                     OR LOWER(TRIM(da.application_status)) LIKE 'confirmed%')))::int AS pending_requests,
           ${ssgCount} AS ssg_enrolments
      FROM course_run cr
      JOIN course c ON c.id = cr.course_id
      CROSS JOIN today
      LEFT JOIN class_auto_cancel ac ON ac.course_run_id = cr.id
     WHERE COALESCE(cr.is_deleted, false) = false
       AND ${oneRun
         ? `cr.id::text = $1 AND COALESCE(cr.end_date, cr.start_date)::date >= today.d`
         : `(
         (cr.start_date::date = today.d AND cr.class_status IS DISTINCT FROM 'Cancelled'
           AND NOT ${pendingRegistration})
         OR (ac.course_run_id IS NOT NULL AND ac.reinstated_at IS NULL
             AND cr.class_status = 'Cancelled'
             AND COALESCE(cr.end_date, cr.start_date)::date >= today.d - ${REINSTATE_WINDOW_DAYS})
       )`}
     ORDER BY cr.start_date, cr.course_run_id`;
}
