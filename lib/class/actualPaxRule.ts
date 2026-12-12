/**
 * A class's actual pax is the learners who took e-attendance (user rule, 2026-12-10).
 *
 * A learner counts only when BOTH hold:
 *   1. their TPGateway enrolment for the run is Confirmed (`ssg_enrolments`, one per
 *      NRIC): LMS-only enrolments (walk-ins, self-registrations, check-in accounts)
 *      never count;
 *   2. they were marked present in at least one session of the run, matched on NRIC
 *      (the attendance row's NRIC or the learner profile of its account; a masked
 *      SSG NRIC matches on its first letter and last 4).
 * A learner who did not take e-attendance is not counted. `actualPaxSql` is the one
 * definition for Past Attendance, Training Hours and payroll (trainer payout
 * num_learners, tier and amount); any new pax, payout or class statistic must use it.
 * `ssgEnrolledPaxSql` (rule 1 only) is shown beside it as "Pax Enrolled".
 *
 * 2026-12-10: Past Attendance showed 20 pax for run 1464483, counting every LMS
 * enrolment; SSG had 14 Confirmed, all of whom took e-attendance. Payroll counted LMS
 * enrolments too, so 447 of 815 pending payouts held the wrong pax.
 *
 * Pure module (no DB import). `alias` is a course_run alias, server-defined only.
 */
function checkAlias(alias: string): void {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error(`Invalid SQL alias: ${alias}`);
}

const SSG_NRIC = `upper(btrim(pc_se.trainee_nric))`;

function ssgConfirmedFrom(alias: string): string {
  return `FROM ssg_enrolments pc_se
         WHERE pc_se.course_run_id = ${alias}.course_run_id
           AND pc_se.enrolment_status = 'Confirmed'`;
}

/** SQL int: learners enrolled on SSG (Confirmed) for the run. */
export function ssgEnrolledPaxSql(alias = 'cr'): string {
  checkAlias(alias);
  return `(SELECT COUNT(DISTINCT COALESCE(NULLIF(${SSG_NRIC}, ''), pc_se.enrolment_id, pc_se.id::text))::int
         ${ssgConfirmedFrom(alias)})`;
}

/**
 * Which attendance marks count (`course_attendance.marked_via`, lib/attendance/markSource.ts):
 * `any` = every present mark (the actual pax); `ssg` = the learner's own SSG e-attendance;
 * `manual` = Manual Attendance (the learner's QR check-in or the trainer's mark). Older
 * marks with no source count only under `any`.
 */
export type PresenceSource = 'any' | 'ssg' | 'manual';

const SOURCE_FILTER: Record<PresenceSource, string> = {
  any: '',
  ssg: ` AND pc_a.marked_via = 'ssg'`,
  manual: ` AND pc_a.marked_via IN ('checkin', 'trainer')`,
};

/** SQL int: the class's actual pax, SSG-enrolled learners who took e-attendance. */
export function actualPaxSql(alias = 'cr'): string {
  return ssgLearnersPresentSql(alias, 'any');
}

/**
 * SQL int: SSG-enrolled learners (Confirmed) marked present in at least one session by
 * the given source. Shown side by side (Enrolled / E-Attendance / Manual) in payroll and
 * on the trainer's screens to compare; the payout uses `actualPaxSql`.
 */
export function ssgLearnersPresentSql(alias = 'cr', source: PresenceSource = 'any'): string {
  checkAlias(alias);
  const matches = (col: string) => `(
              upper(btrim(${col})) = ${SSG_NRIC}
              OR (${SSG_NRIC} LIKE '%*%' AND length(btrim(${col})) >= 4
                  AND right(upper(btrim(${col})), 4) = right(${SSG_NRIC}, 4)
                  AND left(upper(btrim(${col})), 1) = left(${SSG_NRIC}, 1))
            )`;
  return `(SELECT COUNT(DISTINCT ${SSG_NRIC})::int
         ${ssgConfirmedFrom(alias)}
           AND NULLIF(btrim(pc_se.trainee_nric), '') IS NOT NULL
           AND EXISTS (
             SELECT 1
               FROM course_attendance pc_a
               JOIN course_session pc_s ON pc_s.id = pc_a.session_id
               LEFT JOIN learner_profile pc_lp ON pc_lp.user_id = pc_a.user_id
              WHERE pc_s.course_run_id = ${alias}.id
                AND pc_a.is_present${SOURCE_FILTER[source]}
                AND (${matches('pc_a.nric')} OR ${matches('pc_lp.nric')})
           ))`;
}

/**
 * SQL boolean: the run has sessions in the LMS, i.e. e-attendance was recorded here.
 * A class without them (2025, most of Jan-May 2026) has no e-attendance data, so its
 * actual pax is unknown rather than 0: payroll keeps such a payout's figure.
 */
export function runHasLmsSessionsSql(alias = 'cr'): string {
  checkAlias(alias);
  return `EXISTS (SELECT 1 FROM course_session pc_hs
                   WHERE pc_hs.course_run_id = ${alias}.id AND NOT COALESCE(pc_hs.deleted, false))`;
}

/**
 * SQL select-list fragment for the side-by-side comparison of the run aliased `alias`:
 * `enrolled_ssg` (SSG Confirmed), `e_attendance` (present via SSG e-attendance) and
 * `manual_attendance` (present via check-in or trainer mark). The two attendance
 * columns are NULL for a class with no LMS sessions (no attendance data).
 */
export function attendanceComparisonColumnsSql(alias = 'cr'): string {
  checkAlias(alias);
  const hasSessions = runHasLmsSessionsSql(alias);
  return `${ssgEnrolledPaxSql(alias)} AS enrolled_ssg,
        CASE WHEN ${hasSessions} THEN ${ssgLearnersPresentSql(alias, 'ssg')} END AS e_attendance,
        CASE WHEN ${hasSessions} THEN ${ssgLearnersPresentSql(alias, 'manual')} END AS manual_attendance`;
}
