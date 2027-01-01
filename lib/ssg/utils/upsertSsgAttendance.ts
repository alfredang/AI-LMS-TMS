import pool from '../../db';
import { normalizeAttendanceRecord } from './attendance-decrypt';
import { foldUidPlaceholders } from '../../attendance/foldPlaceholders';
import { ensureMarkedViaColumn, SSG_MARK_UPSERT_SQL } from '../../attendance/markSource';
import { isTrainerAttendee } from '../../attendance/ssgTickRule';
import { MarkClaims, sessionIsPastMasking, ssgMarkKey } from '../../attendance/maskedMark';
import { namesMatch } from '../../attendance/linkSsgAttendee';
import { maskNric } from '../../security/piiMaskRule';

/**
 * Upsert one SSG attendance record into course_attendance for a local session.
 *
 * The learner is resolved by NRIC (learner_profile), falling back to the learner
 * enrolled in this run whose email matches the SSG trainee email. Learners who
 * self-enrol at the start of class have no NRIC yet, so their attendance
 * placeholders are keyed `_uid_<userId>` (lib/learner/selfEnrolment.ts) and an
 * NRIC-only row would never link to them — the certificate job then scores them
 * 0% and skips them. On an email match the NRIC is backfilled onto the profile
 * and enrolment, and the placeholder row is folded into the SSG row.
 *
 * This is the automated Manual Attendance tick (lib/attendance/markSource.ts): it fills in rows
 * the trainer did not mark, and never changes a manual mark (QR check-in or trainer), present
 * or absent.
 *
 * The trainer's own SSG sign-in (attendeeType Trainer/Assessor) is not a learner's attendance and
 * is skipped, as on the E-Attendance page.
 *
 * A class past the Data Sanitisation window has masked NRICs: the learner's masked row is updated, never
 * doubled, and no full NRIC is written back (lib/attendance/maskedMark.ts). Pass one `claims` map per
 * session, so two learners with the same last 4 characters keep a row each.
 *
 * Returns false when the record carries no NRIC or is the trainer's.
 */
export async function upsertSsgAttendanceRecord(
  courseRunUuid: string,
  sessionUuid: string,
  att: any,
  claims: MarkClaims = new Map()
): Promise<boolean> {
  if (isTrainerAttendee(att)) return false;
  const normalized = normalizeAttendanceRecord(att);
  if (!normalized) return false;
  const { nric, isPresent } = normalized;
  await ensureMarkedViaColumn();

  const userByNric = await pool.query(
    `SELECT au.id FROM app_user au
     JOIN learner_profile lp ON lp.user_id = au.id
     WHERE lp.nric = $1
     LIMIT 1`,
    [nric]
  );
  let userId: string | null = userByNric.rows[0]?.id || null;
  const classIsOld = await sessionIsPastMasking(pool, sessionUuid);

  const email = (att?.trainee?.email || att?.email || '').toString().trim().toLowerCase();
  if (!userId && email) {
    const userByEmail = await pool.query(
      `SELECT e.user_id FROM enrollment e
       LEFT JOIN app_user au ON au.id = e.user_id
       WHERE e.course_run_id = $1
         AND e.user_id IS NOT NULL
         AND (LOWER(au.email) = $2 OR LOWER(e.email) = $2)
       LIMIT 1`,
      [courseRunUuid, email]
    );
    userId = userByEmail.rows[0]?.user_id || null;

    if (userId && !classIsOld) {
      await pool.query(
        `UPDATE learner_profile SET nric = $2 WHERE user_id = $1 AND COALESCE(nric, '') = ''`,
        [userId, nric]
      );
      await pool.query(
        `UPDATE enrollment SET nric = $3, updated_at = NOW()
         WHERE course_run_id = $1 AND user_id = $2 AND COALESCE(nric, '') = ''`,
        [courseRunUuid, userId, nric]
      );
    }
  }

  // Old class: the NRIC on the learner's enrolment or profile is masked too. The same last 4 characters
  // and the same name, for one learner of this class only, is the learner.
  if (!userId && classIsOld) {
    const masked = await pool.query(
      `SELECT DISTINCT e.user_id, au.full_name FROM enrollment e
         JOIN app_user au ON au.id = e.user_id
         LEFT JOIN learner_profile lp ON lp.user_id = e.user_id
        WHERE e.course_run_id = $1 AND (e.nric = $2 OR lp.nric = $2)`,
      [courseRunUuid, maskNric(nric)]
    );
    const fits = masked.rows.filter((r) => namesMatch(r.full_name, att?.trainee?.name || att?.trainee?.fullName || att?.name));
    if (fits.length === 1) userId = fits[0].user_id;
  }

  const key = await ssgMarkKey(pool, sessionUuid, nric, userId, claims, classIsOld);
  await pool.query(SSG_MARK_UPSERT_SQL, [sessionUuid, userId, key, isPresent]);

  // The learner's `_uid_` placeholder for this session is the same person, not a second
  // learner: fold it into this row (a manual mark on either row wins over the SSG tick).
  if (userId) {
    try {
      await foldUidPlaceholders(pool, sessionUuid, userId);
    } catch (e: any) {
      console.warn('[ssg-attendance] could not fold placeholder row:', e?.message);
    }
  }
  return true;
}
