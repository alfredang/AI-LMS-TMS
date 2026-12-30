/**
 * Nobody registers themselves on a class that has ended (user rule, 2026-12-30).
 *
 * A class takes learners until the end of its last day in Singapore; from the next day its Course
 * Run ID, its enrolment QR code, its practice exam QR code and its attendance QR code register
 * nobody. Before this, each public form stayed open for 30 days after the class, so anyone who had
 * an old Course Run ID could put themselves on a finished class.
 *
 * It is about self-registration only. Staff still add a learner to a past class from the TMS, a
 * learner who is already on the class still signs in, and the personal link emailed for a website
 * order or a Direct Application still opens (that person was registered before the class).
 * Any new public form that puts a person on a class uses this file.
 *
 * Pure: no imports, so pages can use it as well.
 */

/** SQL: the class has ended. `run` is the alias of course_run. A class with no dates has not ended. */
export function classEndedSql(run = 'cr'): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(run)) throw new Error(`classEndedSql: invalid alias "${run}"`);
  return `COALESCE(COALESCE(${run}.end_date, ${run}.start_date)::date < (NOW() AT TIME ZONE 'Asia/Singapore')::date, false)`;
}

/** SQL: a class first opens for self-registration 14 days before it starts, and closes when it ends. */
export function selfRegistrationWindowSql(run = 'cr'): string {
  return `((${run}.start_date IS NULL OR (NOW() AT TIME ZONE 'Asia/Singapore')::date >= ${run}.start_date::date - 14)
    AND NOT ${classEndedSql(run)})`;
}

/** YYYY-MM-DD of a date column, whether the driver gave text or a Date (local midnight). */
function dayOf(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const two = (n: number) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${two(value.getMonth() + 1)}-${two(value.getDate())}`;
  }
  return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
}

/** The same rule for a class already read from the database. */
export function classHasEnded(
  endDate: string | Date | null | undefined, startDate?: string | Date | null, now: Date = new Date()
): boolean {
  const last = dayOf(endDate) || dayOf(startDate);
  return !!last && last < now.toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });
}

/** What a person who tries is told. */
export function classEndedMessage(endDate?: string | Date | null): string {
  const day = dayOf(endDate);
  const on = day
    ? ` on ${new Date(`${day}T00:00:00Z`).toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}`
    : '';
  return `This class ended${on}, so registration is closed.`;
}
