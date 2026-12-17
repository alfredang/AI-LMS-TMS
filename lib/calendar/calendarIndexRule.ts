/**
 * The indexes the calendar rule needs (2026-12-17), as data. Pure module (no DB import), so
 * a test can check it against database/migrations/calendar_query_indexes.sql; the app builds
 * them in lib/calendar/calendarIndexes.ts.
 *
 * The rule in lib/calendar/myCalendarRule.ts asks, per class, "who is enrolled on this run":
 *   - ssg_enrolment_record by course_run_id (has a learner, learner count);
 *   - enrollment by course_run_id (class members, website-order learners, the admin count).
 * Neither table had an index on the run, so each of those questions read the whole table,
 * once per class on screen: over a thousand full scans for one Admin Calendar month.
 *
 * A new per-class lookup in the calendar rule on a column with no index belongs here and in
 * the migration, together.
 */

/** [index name, table, indexed columns]: code constants, never user input. */
export const CALENDAR_INDEXES: ReadonlyArray<readonly [string, string, string]> = [
  ['idx_ssg_enrolment_record_course_run', 'ssg_enrolment_record', 'course_run_id'],
  ['idx_enrollment_course_run', 'enrollment', 'course_run_id'],
];
