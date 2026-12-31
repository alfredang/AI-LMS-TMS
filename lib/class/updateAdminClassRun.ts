import { manualCalendarAction } from '../calendar/manualStatusCalendar';
import pool from '../db';
import { restoreClassCalendarEvents, syncClassCalendarTitle } from '../calendar/ensureClassCalendarEvent';
import { syncClassCalendarWithReport } from '../calendar/triggerClassCalendarSync';
import { forgetAutoCancel } from './autoCancelEmptyClasses';

interface StoredClassStatus {
  id: string;
  class_status: string;
  previous_class_status: string | null;
}

export async function onAdminClassTypeSaved(row: {
  id: string; class_status: string; class_type: string | null; previous_class_type: string | null;
}) {
  const wasVirtual = row.previous_class_type?.trim().toLowerCase() === 'virtual';
  const isVirtual = row.class_type?.trim().toLowerCase() === 'virtual';
  if (row.class_status === 'Cancelled' || wasVirtual === isVirtual) return;
  return syncClassCalendarTitle(row.id);
}

export async function onAdminClassStatusSaved(row: StoredClassStatus, syncOtherStatuses = false) {
  await forgetAutoCancel(row.id);
  if (manualCalendarAction(row.previous_class_status, row.class_status) === 'restore') {
    return restoreClassCalendarEvents(row.id);
  }
  if (syncOtherStatuses) return syncClassCalendarWithReport(row.id);
}

/** Use the locked previous row and the status actually stored by PostgreSQL.
 * Confirmation rules may store Pending even when staff request Confirmed. */
export async function updateAdminClassRun(
  id: string,
  assignments: string[],
  values: unknown[],
  options: { statusChanged: boolean; syncOtherStatuses?: boolean; expectedStatus?: string; requireCourseRun?: boolean }
) {
  const updated = (await pool.query(
    `WITH previous AS (
       SELECT id, class_status, class_type FROM course_run WHERE id = $${values.length + 1}
       ${options.requireCourseRun ? "AND NULLIF(BTRIM(course_run_id), '') IS NOT NULL AND BTRIM(course_run_id) NOT ILIKE 'STAGED-%'" : ''}
       ${options.expectedStatus ? `AND is_deleted IS NOT TRUE AND COALESCE(class_status::text, 'Pending') = $${values.length + 2}` : ''} FOR UPDATE
     )
     UPDATE course_run cr SET ${assignments.join(', ')}
       FROM previous WHERE cr.id = previous.id
       RETURNING cr.id, cr.course_run_id, cr.class_status, cr.virtual_meeting_link, cr.virtual_meeting_host_link,
                 cr.virtual_meeting_provider, previous.class_status AS previous_class_status,
                 cr.class_type, previous.class_type AS previous_class_type`,
    [...values, id, ...(options.expectedStatus ? [options.expectedStatus] : [])]
  )).rows[0];
  if (!updated) return null;
  const { previous_class_status, previous_class_type, ...data } = updated;
  const calendar = options.statusChanged
    ? await onAdminClassStatusSaved({ id: data.id, class_status: data.class_status, previous_class_status }, options.syncOtherStatuses)
    : undefined;
  const calendarTitleWarning = await onAdminClassTypeSaved({ ...data, previous_class_type });
  return { data, calendar, calendarTitleWarning };
}
