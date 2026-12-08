import { classMemberSql } from '../enrolment/classMembership';

/**
 * Which classes count towards a trainer's Training Hours (user rule, 2026-12-08).
 *
 * A class counts only when it really ran:
 *   - it has ended (end date on or before today, Singapore time);
 *   - it is not Cancelled and not deleted;
 *   - it has at least one learner enrolled (a class member under `classMemberSql`);
 *   - it has real e-attendance: at least one learner marked present in one of
 *     its (not deleted) sessions.
 *
 * Before this, every ended run assigned to the trainer counted, so cancelled,
 * empty and duplicate runs inflated the totals (a trainer showed 92 "completed
 * courses" where about 50 had learners and attendance).
 *
 * The web Training Hours page (`/api/courses/trainer-hours`) and the mobile apps
 * (`/api/mobile/hours`) both use this predicate. Callers must run
 * `ensureClassMembershipTables()` first. Pure module (no DB import).
 */
export function trainingHoursClassSql(alias = 'cr'): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error(`Invalid SQL alias: ${alias}`);
  const r = alias;
  return `(
    NOT COALESCE(${r}.is_deleted, false)
    AND COALESCE(${r}.class_status::text, '') <> 'Cancelled'
    AND ${r}.start_date IS NOT NULL AND ${r}.end_date IS NOT NULL
    AND ${r}.end_date <= (now() AT TIME ZONE 'Asia/Singapore')::date
    AND EXISTS (
      SELECT 1 FROM enrollment th_e
      WHERE th_e.course_run_id = ${r}.id
        AND ${classMemberSql('th_e')}
    )
    AND EXISTS (
      SELECT 1
      FROM course_attendance th_a
      JOIN course_session th_s ON th_s.id = th_a.session_id
      WHERE th_s.course_run_id = ${r}.id
        AND NOT COALESCE(th_s.deleted, false)
        AND th_a.is_present
    )
  )`;
}
