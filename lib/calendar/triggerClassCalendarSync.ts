import { manualCalendarAction } from './manualStatusCalendar';
import pool from '../db';
import { runHasLearnersSql } from '../class/confirmedClassRule';
import { calendarWsqCourseSql } from './myCalendarRule';
import {
  ensureClassCalendarEvent, removeClassCalendarEvents, storeClassMeetIfMissing, syncClassAttendees, syncExistingCalendarCourseInfo,
} from './ensureClassCalendarEvent';

/**
 * Fire-and-forget calendar reconciliation for one class after a learner/trainer
 * add/remove (or a status change). NON-BLOCKING and never throws — calendar
 * issues must never break enrollment/assignment flows.
 *
 * Enforces the gating per change:
 *   has a learner (any source: runHasLearnersSql) AND not Cancelled
 *       -> ensure the class's ONE Google event (later days as repeat dates) with ONE Meet room for
 *          every day, store that Meet as the class's Virtual Class Link, sync attendees, then the
 *          course-info/Meet pass, the same steps a Direct Application takes (user rule, 2026-12-17)
 *   Cancelled -> remove the class's events
 * A non-WSQ (C-code) class is left to the ai-mms calendar (calendarWsqCourseSql).
 *
 * `courseRunId` may be the course_run UUID or the SSG run id.
 */
export function triggerClassCalendarSync(courseRunId: string): void {
  void syncClassCalendarNow(courseRunId);
}

/** The same work, awaitable, for a caller that follows many classes one after another. Never throws. */
export async function syncClassCalendarNow(courseRunId: string): Promise<void> {
  await syncClassCalendarWithReport(courseRunId);
}

/** The manual control also needs to surface a partial Google failure after the TMS commit. */
export async function syncClassCalendarWithReport(courseRunId: string): Promise<{ status: string; reason?: string }> {
  if (!courseRunId) return { status: 'review' };
  try {
    const row = (await pool.query<{ id: string; class_status: string | null; has_learner: boolean; funded: boolean }>(
      `SELECT cr.id, cr.class_status,
              (EXISTS(SELECT 1 FROM enrollment e WHERE e.course_run_id = cr.id AND e.enrolment_status='Confirmed')
                OR ${runHasLearnersSql('cr')}) AS has_learner,
              ${calendarWsqCourseSql('cr')} AS funded
         FROM course_run cr
        WHERE cr.id::text = $1 OR cr.course_run_id = $1 LIMIT 1`,
      [courseRunId]
    )).rows[0];
    if (!row) return { status: 'review' };
    // Deletion happens ONLY on a manual Cancel (class_status = 'Cancelled').
    // A class that merely has no confirmed learners (but isn't cancelled) is
    // left ALONE — we never delete its calendar events as a side effect of
    // losing learners or a trainer. Reschedules remove empty days separately
    // via reconcileRunCalendar (also UI-triggered).
    if (manualCalendarAction(null, row.class_status || 'Pending') === 'remove') {
      const removed = await removeClassCalendarEvents(row.id, { reason: 'class cancelled', requireCancelled: true });
      return removed.errors || removed.status !== 'ok'
        ? { status: 'review', reason: removed.reason || 'Check remaining Google events.' }
        : { status: 'removed' };
    } else if (row.has_learner && row.funded) {
      const applied = await ensureClassCalendarEvent(row.id);
      if (applied.meetLink) await storeClassMeetIfMissing(row.id, applied.meetLink);
      const attendees = await syncClassAttendees(row.id);
      const info = await syncExistingCalendarCourseInfo({ courseRunId: row.id });
      if (applied.status !== 'ok' || applied.errors || applied.reviews || attendees.errors || attendees.status !== 'ok' || info.errors || info.conflicts || info.status === 'skipped') {
        return { status: 'review', reason: applied.reason || attendees.reason || 'Verify the class event and guests.' };
      }
      return { status: 'synced' };
    }
    return { status: 'unchanged' };
  } catch { return { status: 'review', reason: 'Unable to verify the Google Calendar update.' }; }
}
