/**
 * The three calendars and which classes each shows (user rule, 2026-12-14):
 *
 *   - Learner Calendar (Learner role; was "My Calendar"): the learner's own classes,
 *     CONFIRMED only, past, current and upcoming.
 *   - Trainer Calendar (Trainer role; was "My Calendar"): the trainer's own classes,
 *     CONFIRMED only, past, current and upcoming.
 *   - Admin Calendar (Admin → Admin Calendar): every class, Confirmed, Pending
 *     and Cancelled, past, current and upcoming, with learner details,
 *     enrolment IDs and the assigned trainer (ADMIN_CALENDAR_STATUSES).
 *
 * Every calendar shows the class's venue, Google Meet link, mode of training,
 * course run ID, course title and course code.
 *
 * History: 2026-12-10 the personal calendars hid Cancelled classes and showed a
 * Pending class on its future days; 2026-12-14 they show Confirmed classes only,
 * because a Pending class has no learners and may never run.
 *
 * Pure module (no DB import): safe for API routes and client components.
 */

/** SGT "today" as compact YYYYMMDD text, the format of course_session.start_date. */
export const SGT_TODAY_COMPACT_SQL = `to_char((NOW() AT TIME ZONE 'Asia/Singapore')::date, 'YYYYMMDD')`;

/** The statuses the Admin Calendar shows (and selects by default). */
export const ADMIN_CALENDAR_STATUSES = ['Confirmed', 'Pending', 'Cancelled'] as const;

/**
 * SQL boolean for the Learner and Trainer calendars: show a class day only when
 * the class (status `statusExpr`) is Confirmed, whatever the day. `statusExpr` is
 * a server-defined SQL expression, never user input.
 */
export function myCalendarClassVisibleSql(statusExpr: string): string {
  return `(COALESCE(${statusExpr}::text, '') = 'Confirmed')`;
}

/** TS form of myCalendarClassVisibleSql. */
export function myCalendarClassVisible(status: string | null | undefined): boolean {
  return (status || '').trim() === 'Confirmed';
}
