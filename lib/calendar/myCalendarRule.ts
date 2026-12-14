/**
 * The three calendars and which classes each shows (user rule, 2026-12-14):
 *
 *   - Learner Calendar (Learner role; was "My Calendar"): the learner's own classes,
 *     CONFIRMED only, past, current and upcoming.
 *   - Trainer Calendar (Trainer role; was "My Calendar"): the trainer's own classes,
 *     CONFIRMED only, past, current and upcoming.
 *   - Admin Calendar (Admin → Admin Calendar): every class that has a learner,
 *     past, current and upcoming, with learner details, enrolment IDs and the
 *     assigned trainer. Its colour comes from adminCalendarStatus (user rule,
 *     2026-12-14): Cancelled (red) when the class is Cancelled, Confirmed (green)
 *     with an assigned trainer, otherwise Pending (orange); a class with no learner
 *     is not shown at all.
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

export type AdminCalendarStatus = typeof ADMIN_CALENDAR_STATUSES[number];

/**
 * The Admin Calendar's status for a class (user rule, 2026-12-14), which sets its colour:
 *   - no learner                      → null: the class is not shown;
 *   - learner + class Cancelled       → 'Cancelled' (red);
 *   - learner + an assigned trainer   → 'Confirmed' (green);
 *   - learner + no trainer            → 'Pending' (orange).
 * `hasLearners` is the class's learner rule (`runHasLearnersSql` in
 * lib/class/confirmedClassRule.ts: an enrolment that is not Admin Removed / Withdrawn /
 * Cancelled, a present mark, an SSG enrolment that is not Cancelled / Withdrawn, or a
 * self-registration request). `hasTrainer` is a trainer assigned on the TMS, else the
 * trainer on TPGateway. The stored class status is used only for Cancelled.
 */
export function adminCalendarStatus(input: {
  classStatus: string | null | undefined;
  hasLearners: boolean;
  hasTrainer: boolean;
}): AdminCalendarStatus | null {
  if (!input.hasLearners) return null;
  if ((input.classStatus || '').trim() === 'Cancelled') return 'Cancelled';
  return input.hasTrainer ? 'Confirmed' : 'Pending';
}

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
