import pool from '../db';
import { restoreClassCalendarEvents } from '../calendar/ensureClassCalendarEvent';
import { calendarWsqCourseSql } from '../calendar/myCalendarRule';
import { isEnrollableDaStatus } from '../da-status';

/** Only current and upcoming TMS runs can take a new registration after cancellation. */
export const REOPENABLE_RUN_SQL = `cr.is_deleted IS NOT TRUE
  AND cr.course_run_id NOT LIKE 'STAGED-%'
  AND COALESCE(cr.end_date, cr.start_date) >= (NOW() AT TIME ZONE 'Asia/Singapore')::date
  AND ${calendarWsqCourseSql('cr')}`;

/**
 * Called at the first accepted registration, never by a calendar repair or a
 * billing retry. An order's first binding and its status change commit together
 * so the restore can use that booking even if SSG has no sessions yet.
 */
export async function reopenForRegistration(
  runId: string, { orderId, syncCalendar = true }: { orderId?: string; syncCalendar?: boolean } = {},
) {
  const key = String(runId ?? '').trim();
  if (!key) return;
  const registration = orderId
    ? `UPDATE order_intake SET course_run_uuid = $1::uuid, updated_at = NOW()
         WHERE id = $2 AND course_run_uuid IS NULL AND cancelled_at IS NULL
           AND historical_calendar_only IS NOT TRUE AND state IN ('received', 'class_pending')
         RETURNING course_run_uuid AS id`
    : `SELECT id FROM course_run
         WHERE (course_run_id = $1 OR id::text = $1) AND is_deleted IS NOT TRUE`;
  const { rows } = await pool.query<{ id: string }>(
    `WITH registration AS (${registration})
     UPDATE course_run cr SET class_status = 'Pending', updated_at = NOW()
       FROM registration r
      WHERE cr.id = r.id AND (SELECT count(*) FROM registration) = 1
        AND cr.class_status = 'Cancelled' AND ${REOPENABLE_RUN_SQL}
      RETURNING cr.id`,
    orderId ? [key, orderId] : [key],
  );
  const id = rows[0]?.id;
  if (!id) return;

  // Keep the empty-class job's history, without letting it restore an old status.
  try {
    if ((await pool.query("SELECT to_regclass('public.class_auto_cancel') AS present")).rows[0]?.present) {
      await pool.query(`UPDATE class_auto_cancel SET reinstated_at = NOW()
        WHERE course_run_id = $1 AND reinstated_at IS NULL
          AND EXISTS (SELECT 1 FROM course_run WHERE id = $1 AND class_status <> 'Cancelled')`, [id]);
    }
  } catch (error) {
    console.warn('[registration] Could not close the automatic cancellation for', id, error);
  }
  if (!syncCalendar) return { status: 'skipped' as const, reason: 'Calendar sync was not requested' };
  const calendar = await restoreClassCalendarEvents(id);
  if (calendar.status !== 'restored') console.warn('[registration] Google Calendar needs review', id, calendar);
  return calendar;
}

export async function reopenForDirectApplication(
  row: { course_run_id: string; application_status: string }, previousStatus?: string,
) {
  if (isEnrollableDaStatus(row.application_status) && !isEnrollableDaStatus(previousStatus)) {
    return reopenForRegistration(row.course_run_id);
  }
}
