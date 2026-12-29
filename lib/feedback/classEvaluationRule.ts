/**
 * Which classes get a Class Evaluation email, and how it is worded (user request, 2026-12-29:
 * "find out why it was not sent and fix the issue"). Pure: no database, no email.
 *
 * Two gaps lost evaluations for good:
 *  1. The job took Confirmed classes only, and since 2026-12-17 a class with no trainer on record is
 *     Pending. Run 1553902 (ended 2026-12-18, 40 responses) was skipped on its last day. Course Feedback
 *     proves the class ran, so only a Cancelled or deleted class is left out; with no trainer on record
 *     the email goes to the Cc list.
 *  2. The job looked at classes that ended today only, so feedback given after that evening's run was
 *     never emailed (run 1485349: all three responses came six days later). Responses not emailed yet
 *     now go with the next run, up to EVALUATION_LATE_DAYS after the class ended. Each response is
 *     still emailed once.
 */
export const EVALUATION_LATE_DAYS = 14;

/** The class ran: not Cancelled, not deleted. `cr` is the course_run alias. */
export function evaluationClassRanSql(cr = 'cr'): string {
  return `${cr}.class_status::text IS DISTINCT FROM 'Cancelled' AND COALESCE(${cr}.is_deleted, false) = false`;
}

/** The class ran and ended today (SGT) or within the last EVALUATION_LATE_DAYS days. */
export function evaluationEmailClassSql(cr = 'cr'): string {
  const today = `(NOW() AT TIME ZONE 'Asia/Singapore')::date`;
  return `${evaluationClassRanSql(cr)} AND ${cr}.end_date BETWEEN ${today} - ${EVALUATION_LATE_DAYS} AND ${today}`;
}

export function evaluationSubject(p: {
  tag: string; courseTitle: string; runCode: string; late: boolean; noTrainer: boolean;
}): string {
  return `[${p.tag}] Class Evaluation - ${p.courseTitle} (${p.runCode})`
    + `${p.late ? ' - late feedback' : ''}${p.noTrainer ? ' - no trainer on record' : ''}`;
}
