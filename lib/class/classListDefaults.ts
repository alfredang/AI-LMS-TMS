// The default view of each class list (Admin → Class Management), in one place.
//
// The Class Management cards count each list with exactly these filters, so the
// number on a card always equals the number the list shows when it opens
// (user rule 2026-12-08). The lists start from (and Clear returns to) the same
// values. Change a default here, never in one place only. DB-free: imported by
// the client.

/** Ongoing Classes: Confirmed classes in session today that have learners. */
export const ONGOING_LIST_DEFAULTS = {
  classStatus: 'Confirmed',
  learnerFilter: 'withLearners',
} as const;

/** Upcoming Classes: active (Confirmed or Pending) classes with learners, starting within 30 days. */
export const UPCOMING_LIST_DEFAULTS = {
  classStatus: 'ActiveOnly',
  learnerFilter: 'withLearners',
  thresholdDays: '30',
  atRiskDays: '7',
} as const;

/**
 * Completed Classes: every Confirmed class with learners that has ended, whether or
 * not its grading is finished (a class still being graded must show, 2026-12-08).
 */
export const COMPLETED_LIST_DEFAULTS = {
  classStatus: 'Confirmed',
  learnerFilter: 'withLearners',
  assessmentFilter: 'all',
} as const;

/** Query string for a list's default view, one row (only the count is wanted). */
export function defaultListQuery(defaults: Record<string, string>): string {
  return new URLSearchParams({ page: '0', limit: '1', ...defaults }).toString();
}

/**
 * SQL predicate: the class (course_run aliased `run`) has learners, meaning an
 * enrolment row or a learner marked present in digital attendance (some learners are
 * only on the attendance sheet). Server-side only; `run` is a fixed identifier.
 */
export function classHasLearnersSql(run = 'cr'): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(run)) throw new Error(`Invalid SQL alias: ${run}`);
  return `(
    EXISTS (SELECT 1 FROM enrollment hl_e WHERE hl_e.course_run_id = ${run}.id)
    OR EXISTS (
      SELECT 1 FROM course_attendance hl_a
      JOIN course_session hl_s ON hl_s.id = hl_a.session_id
      WHERE hl_s.course_run_id = ${run}.id AND hl_a.is_present
    )
  )`;
}
