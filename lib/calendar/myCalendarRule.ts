/**
 * Which class days My Calendar shows (user rule, 2026-12-10), for Trainers and
 * Learners alike:
 *   - a Cancelled class never shows;
 *   - a past or current day (on or before today, SGT) shows only when the class is
 *     Confirmed;
 *   - a future day shows any class that is not Cancelled, so a class still waiting
 *     to be confirmed (Pending, Unconfirmed, Reschedule) can be seen ahead of time.
 *
 * Decided per session day, not per class: a multi-day Pending class shows only its
 * days after today.
 *
 * 2026-12-10: the trainer's December calendar showed Cancelled runs 1493439/1493440
 * (7–8 Dec) and 1361798/1361799 (9 Dec) in red beside the classes that ran.
 *
 * Pure module (no DB import): safe for API routes and client components.
 */

/** SGT "today" as compact YYYYMMDD text, the format of course_session.start_date. */
export const SGT_TODAY_COMPACT_SQL = `to_char((NOW() AT TIME ZONE 'Asia/Singapore')::date, 'YYYYMMDD')`;

/**
 * SQL boolean: show the class day `dateExpr` (compact YYYYMMDD text) of a class whose
 * status is `statusExpr`. Both are server-defined SQL expressions, never user input.
 */
export function myCalendarDayVisibleSql(statusExpr: string, dateExpr: string): string {
  return `(
    COALESCE(${statusExpr}::text, '') <> 'Cancelled'
    AND (${dateExpr} > ${SGT_TODAY_COMPACT_SQL} OR ${statusExpr}::text = 'Confirmed')
  )`;
}

/** TS form of myCalendarDayVisibleSql. `date` and `today` are YYYY-MM-DD (SGT). */
export function myCalendarDayVisible(status: string | null | undefined, date: string, today: string): boolean {
  const s = (status || '').trim();
  if (s === 'Cancelled') return false;
  return date > today || s === 'Confirmed';
}
