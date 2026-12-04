import pool from '../db';
import { learnerMovedAwayFromRun } from '../calendar/learnerRunGuard';
import { applicationCalendar } from '../calendar/applicationCalendar';

/** Compatibility API. All event creation and guest writes delegate to the shared engine. */
export async function addDaLearnerToCalendar(learnerEmail: string, courseRunUuid: string, _courseTitle: string,
  _fallbackStartDate?: string | Date | null, _fallbackCourseCode?: string, _fallbackRunId?: string,
  options?: { requireActiveDaApplication?: boolean }): Promise<{ totalSessions: number; addedTo: number }> {
  const out = await applicationCalendar(options?.requireActiveDaApplication === false ? 'native' : 'da', learnerEmail, courseRunUuid, 'add');
  return { totalSessions: out.totalSessions, addedTo: out.changed };
}
export async function removeDaLearnerFromCalendar(learnerEmail: string, courseRunUuid: string, _courseTitle: string,
  _fallbackStartDate?: string | Date | null, options: { throwOnError?: boolean; allowDisabled?: boolean } = {}): Promise<{ totalSessions: number; removedFrom: number }> {
  const out = await applicationCalendar('da', learnerEmail, courseRunUuid, 'remove', options);
  return { totalSessions: out.totalSessions, removedFrom: out.changed };
}

export async function syncAllDaApplicantsToCalendar(courseRunUuid: string): Promise<void> {
  try {
    // 1. Resolve internal course_run_id (external string) to link with da_application
    const runRes = await pool.query(
      `SELECT course_run_id, (SELECT title FROM course WHERE id = course_run.course_id) as course_title 
       FROM course_run WHERE id::text = $1 OR course_run_id = $1 LIMIT 1`,
      [courseRunUuid]
    );
    if (runRes.rows.length === 0) return;

    const ssgRunId = runRes.rows[0].course_run_id;
    const courseTitle = runRes.rows[0].course_title || '';

    // 2. Find confirmed DA apps
    // We check both internal and external IDs in da_application.course_run_id
    const daRes = await pool.query(
      `SELECT id, trainee_email, trainee_id, course_title 
       FROM da_application 
       WHERE (course_run_id = $1 OR course_run_id = $2)
         AND enrolment_status = 'Confirmed'
         AND LOWER(application_status) NOT IN ('cancelled', 'rejected', 'failed')
         AND trainee_email IS NOT NULL`,
      [courseRunUuid, ssgRunId]
    );

    if (daRes.rows.length === 0) return;

    console.log(`🔄 [da-calendar-sync] Syncing ${daRes.rows.length} DA applicants for course run ${courseRunUuid}`);

    for (const da of daRes.rows) {
      // Skip applicants who have since moved to another run of this course — their
      // application row still points here, which used to re-add them to this
      // (old) class's event every time its sessions were synced.
      if (await learnerMovedAwayFromRun(courseRunUuid, da.trainee_email, da.trainee_id)) {
        console.log(`⏭️  [da-calendar-sync] ${da.trainee_email} moved to another run — not re-adding to ${ssgRunId}`);
        continue;
      }
      const result = await addDaLearnerToCalendar(
        da.trainee_email,
        courseRunUuid,
        da.course_title || courseTitle
      );
      if (result.addedTo > 0) {
        await pool.query(
          `UPDATE da_application SET calendar_added = true WHERE id = $1`,
          [da.id]
        );
      }
    }
  } catch (err) {
    console.error(`❌ [da-calendar-sync] Batch sync failed:`, err);
  }
}

/**
 * Background retry mechanism to sweep for DA applications that are confirmed 
 * but missed the calendar step (e.g. because the event didn't exist yet).
 */
export async function retryFailedCalendarSyncs(): Promise<void> {
  try {
    const daRes = await pool.query(
      `SELECT id, trainee_email, trainee_id, course_title, course_run_id, course_start_date 
       FROM da_application 
       WHERE enrolment_status = 'Confirmed'
         AND (calendar_added IS NOT TRUE)
         AND trainee_email IS NOT NULL
         AND (LOWER(application_status) = 'confirm application' OR LOWER(application_status) LIKE 'confirmed%')`
    );

    if (daRes.rows.length === 0) return;

    console.log(`🔄 [da-calendar-sync] Retrying ${daRes.rows.length} missing calendar syncs...`);

    let successCount = 0;
    for (const da of daRes.rows) {
      // Resolve internal course_run UUID
      const runRes = await pool.query(
        `SELECT id FROM course_run 
         WHERE (id::text = $1 OR course_run_id = $1) 
           AND is_deleted IS NOT TRUE LIMIT 1`,
        [da.course_run_id]
      );
      
      const courseRunUuid = runRes.rows[0]?.id;

      // The application still names the run applied for; a learner since moved to
      // another run of the course must not be put back on this one.
      if (await learnerMovedAwayFromRun(String(courseRunUuid || da.course_run_id), da.trainee_email, da.trainee_id)) {
        console.log(`⏭️  [da-calendar-sync] retry: ${da.trainee_email} moved to another run — not re-adding to ${da.course_run_id}`);
        continue;
      }
      
      const calResults = await addDaLearnerToCalendar(
        da.trainee_email,
        courseRunUuid || da.course_run_id,
        da.course_title || '',
        da.course_start_date
      );
      
      if (calResults.addedTo > 0) {
        await pool.query(
          `UPDATE da_application SET calendar_added = true WHERE id = $1`,
          [da.id]
        );
        successCount++;
      }
    }
    
    if (successCount > 0) {
      console.log(`✅ [da-calendar-sync] Successfully retried and added ${successCount} learners to the calendar.`);
    }

    // NEW: Proactive removal for cancelled applications
    const cancelledRes = await pool.query(
      `SELECT id, trainee_email, course_title, course_run_id, course_start_date 
       FROM da_application 
       WHERE calendar_added IS TRUE
         AND trainee_email IS NOT NULL
         AND LOWER(application_status) IN ('cancelled', 'rejected', 'failed')`
    );

    if (cancelledRes.rows.length > 0) {
      console.log(`🗑️ [da-calendar-sync] Found ${cancelledRes.rows.length} cancelled applications still marked as on calendar. Removing...`);
      for (const da of cancelledRes.rows) {
         // Resolve internal course_run UUID
         const runRes = await pool.query(
           `SELECT id FROM course_run 
            WHERE (id::text = $1 OR course_run_id = $1) 
              AND is_deleted IS NOT TRUE LIMIT 1`,
           [da.course_run_id]
         );
         
         const courseRunUuid = runRes.rows[0]?.id || da.course_run_id;
         const removeRes = await removeDaLearnerFromCalendar(
           da.trainee_email,
           courseRunUuid,
           da.course_title || '',
           da.course_start_date
         );

         if (removeRes.removedFrom > 0 || removeRes.totalSessions > 0) {
            await pool.query(`UPDATE da_application SET calendar_added = false WHERE id = $1`, [da.id]);
         }
      }
    }
  } catch (err) {
    console.error(`❌ [da-calendar-sync] Retry sweep failed:`, err);
  }
}
