import pool from '../db';
import { attendedBlockMessage, cancelBlockedByAttendance, LEARNER_ATTENDED_CODE } from './attendedCancelRule';

export interface AttendedLearnerRef {
  /** course_run.id (uuid) or the SSG course run ID; either finds the class. */
  run: string;
  userId?: string | null;
  email?: string | null;
  nric?: string | null;
  /** TPGateway enrolment reference (ENR-…): the learner is found from the stored SSG records. */
  enrolmentRef?: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * How many sessions of the run the learner is marked present in. Null when it cannot be read
 * (the caller then lets the action through, with a warning: the guard must never stop staff on a bug).
 */
export async function presentSessionsOnRun(ref: AttendedLearnerRef): Promise<number | null> {
  const run = String(ref.run || '').trim();
  if (!run) return null;
  const userId = ref.userId && UUID.test(String(ref.userId)) ? String(ref.userId) : null;
  try {
    const r = await pool.query<{ n: number }>(
      `WITH run AS (
         SELECT id FROM course_run
          WHERE ($1::uuid IS NOT NULL AND id = $1::uuid) OR ($2 <> '' AND course_run_id::text = $2)
       ),
       ids AS (
         SELECT au.id AS user_id FROM app_user au
          WHERE ($3::uuid IS NOT NULL AND au.id = $3::uuid)
             OR ($4 <> '' AND (LOWER(au.email) = $4 OR LOWER(COALESCE(au.secondary_email, '')) = $4
                  OR $4 = ANY (SELECT LOWER(TRIM(x)) FROM unnest(COALESCE(au.additional_emails, '{}')) AS x)))
         UNION
         SELECT e.user_id FROM enrollment e JOIN run ON run.id = e.course_run_id
          WHERE e.user_id IS NOT NULL
            AND (($6 <> '' AND e.enrolment_id = $6) OR ($4 <> '' AND LOWER(COALESCE(e.email, '')) = $4))
       ),
       nrics AS (
         SELECT UPPER($5) AS nric WHERE $5 <> ''
         UNION SELECT UPPER(lp.nric) FROM learner_profile lp JOIN ids ON ids.user_id = lp.user_id
                WHERE NULLIF(TRIM(lp.nric), '') IS NOT NULL
         UNION SELECT UPPER(e.nric) FROM enrollment e JOIN run ON run.id = e.course_run_id
                WHERE NULLIF(TRIM(e.nric), '') IS NOT NULL
                  AND (e.user_id IN (SELECT user_id FROM ids) OR ($6 <> '' AND e.enrolment_id = $6))
         UNION SELECT UPPER(r.raw_data #>> '{enrolment,trainee,id}') FROM ssg_enrolment_record r
                WHERE $6 <> '' AND r.enrolment_reference = $6
                  AND NULLIF(r.raw_data #>> '{enrolment,trainee,id}', '') IS NOT NULL
       )
       SELECT COUNT(DISTINCT ca.session_id)::int AS n
         FROM course_attendance ca
         JOIN course_session cs ON cs.id = ca.session_id
         JOIN run ON run.id = cs.course_run_id
        WHERE ca.is_present = TRUE
          AND ( ca.user_id IN (SELECT user_id FROM ids)
             OR UPPER(ca.nric) IN (SELECT nric FROM nrics)
             OR ca.nric IN (SELECT '_uid_' || user_id::text FROM ids) )`,
      [
        UUID.test(run) ? run : null,
        UUID.test(run) ? '' : run,
        userId,
        String(ref.email || '').trim().toLowerCase(),
        String(ref.nric || '').trim().toUpperCase(),
        String(ref.enrolmentRef || '').trim(),
      ]
    );
    return r.rows[0]?.n ?? 0;
  } catch (err: any) {
    console.warn('[attendedCancelGuard] could not read attendance, guard not applied:', err?.message || err);
    return null;
  }
}

export interface AttendedGuardResult {
  blocked: boolean;
  code?: typeof LEARNER_ATTENDED_CODE;
  presentSessions: number | null;
  message?: string;
}

/** The one check every cancel / removal path calls before it changes anything. */
export async function guardAttendedLearner(
  ref: AttendedLearnerRef,
  opts: { override?: boolean; what?: 'cancel' | 'remove'; who?: string } = {}
): Promise<AttendedGuardResult> {
  if (opts.override === true) return { blocked: false, presentSessions: null };
  const presentSessions = await presentSessionsOnRun(ref);
  if (!cancelBlockedByAttendance({ presentSessions, override: opts.override })) {
    return { blocked: false, presentSessions };
  }
  const who = opts.who || String(ref.email || ref.enrolmentRef || '').trim();
  return {
    blocked: true,
    code: LEARNER_ATTENDED_CODE,
    presentSessions,
    message: attendedBlockMessage(who, presentSessions as number, opts.what || 'cancel'),
  };
}
