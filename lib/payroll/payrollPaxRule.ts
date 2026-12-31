/**
 * Payroll pax = the number of attendees the TMS holds for the class: on each session, the
 * distinct learners marked present; the class's pax is the highest of those sessions. It
 * matches the "No. of Attendees" TPGateway shows for each session (user decision,
 * 2026-12-30: "just for payroll", "the number of attendees").
 *
 * A learner counts once per session, however many rows the TMS holds for them: rows of one
 * account count as one person, and a row with no account counts by NRIC. A learner's `_uid_`
 * placeholder row with no account is not a person, so it is left out. Present marks count
 * from SSG e-attendance (`ssg`), a learner's check-in (`checkin`) and a trainer's mark
 * (`trainer`); a row with no source (older data) does not count, because the TMS cannot tell
 * whether it came from SSG. A trainer on the class is never a learner.
 *
 * Only payroll uses this count. Past Attendance and Training Hours keep `actualPaxSql`
 * (lib/class/actualPaxRule.ts), which needs a Confirmed SSG enrolment.
 */
const PRESENT_SOURCES = ['ssg', 'checkin', 'trainer'];

function checkAlias(alias: string): void {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error(`Invalid SQL alias: ${alias}`);
}

/** SQL int: the payroll pax of the class aliased `alias` (course_run), see the rule above. */
export function payrollAttendeesSql(alias = 'cr'): string {
  checkAlias(alias);
  const sources = PRESENT_SOURCES.map((s) => `'${s}'`).join(', ');
  return `(SELECT COALESCE(MAX(pp.n), 0)::int FROM (
      SELECT COUNT(DISTINCT CASE
               WHEN pa.user_id IS NOT NULL THEN 'u:' || pa.user_id::text
               ELSE upper(btrim(pa.nric)) END)::int AS n
        FROM course_session ps
        JOIN course_attendance pa ON pa.session_id = ps.id
       WHERE ps.course_run_id = ${alias}.id
         AND NOT COALESCE(ps.deleted, false)
         AND pa.is_present
         AND pa.marked_via IN (${sources})
         AND NOT (pa.user_id IS NULL AND COALESCE(pa.nric, '') LIKE '\\_uid\\_%')
         AND NOT EXISTS (
           SELECT 1 FROM course_run_trainer pt
            WHERE pt.course_run_id = ${alias}.id AND pt.trainer_id = pa.user_id)
       GROUP BY ps.id) pp)`;
}
