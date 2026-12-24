/**
 * Which TMS class a storefront order means when more than one class of the course starts on
 * the order's date (lib/orderIntake/orderIntakeClass.ts, findTmsClass).
 *
 * The storefront sells a one-day and a two-day class on the same start day as separate runs,
 * so the start date alone can match two. The order's end date settles it: the one class that
 * ends on that day. Anything else (no end date, none or several ending that day) stays for
 * staff, exactly as before. Pure: no database, no network.
 */
export interface SameStartClass { id: string; course_run_id: string; end_day: string | null }

export function pickByEndDate<T extends SameStartClass>(rows: T[], orderEndDate: string | null): T[] {
  if (rows.length <= 1 || !orderEndDate) return rows;
  const matching = rows.filter((r) => r.end_day === orderEndDate);
  return matching.length === 1 ? matching : rows;
}
