/**
 * "Check Google Calendar" on a class in the Admin Calendar: staff ask for ONE class to be compared with Google
 * again. The calendar worker only looks at a class when something about it changes, so an event that went
 * missing or wrong earlier is never looked at again. This saves the request; the database trigger on
 * admin_calendar_recheck queues the class and the one worker does the rest (googleCalendarWriter.ts).
 * It changes nothing on the class, writes only what differs, and can never take a class off Google Calendar.
 */
import pool from '../db';
import { calendarCheckState, type CalendarCheckRow, type CalendarCheckState } from './stuckCalendarRule';

/** Seconds between two requests for the same class. */
export const RECHECK_EVERY_SECONDS = 60;

export async function readCalendarCheck(courseRunUuid: string): Promise<CalendarCheckState> {
  const row = (await pool.query<CalendarCheckRow>(`SELECT q.attempts, q.last_result, a.applied_at, COALESCE(a.snapshot ? 'digest', false) AS checked
    FROM (SELECT $1::text AS key) k
    LEFT JOIN admin_calendar_status_queue q ON q.class_key = k.key
    LEFT JOIN admin_calendar_applied a ON a.class_key = k.key`, [courseRunUuid])).rows[0];
  return calendarCheckState(row);
}

export type RecheckAnswer = { ok: true } | { ok: false; status: number; error: string };

export async function requestCalendarRecheck(courseRunUuid: string, requestedBy: string): Promise<RecheckAnswer> {
  const run = (await pool.query<{ open: boolean }>(`SELECT cr.is_deleted IS NOT TRUE
      AND cr.class_status::text IS DISTINCT FROM 'Cancelled'
      AND COALESCE(cr.end_date, cr.start_date) >= (NOW() AT TIME ZONE 'Asia/Singapore')::date AS open
    FROM course_run cr WHERE cr.id = $1`, [courseRunUuid])).rows[0];
  if (!run) return { ok: false, status: 404, error: 'Class not found' };
  if (!run.open) return { ok: false, status: 409, error: 'Only a class that is running or still to come can be checked' };
  const saved = await pool.query(`INSERT INTO admin_calendar_recheck AS r (course_run_id, requested_by) VALUES ($1, $2)
    ON CONFLICT (course_run_id) DO UPDATE SET requested_by = EXCLUDED.requested_by, requested_at = now()
    WHERE r.requested_at < now() - interval '${RECHECK_EVERY_SECONDS} seconds'`, [courseRunUuid, requestedBy]);
  return saved.rowCount ? { ok: true } : { ok: false, status: 429, error: 'This class was checked a moment ago. Try again in a minute' };
}
