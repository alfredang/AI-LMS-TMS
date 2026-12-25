import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { removeDaLearnerFromCalendar } from '../../../lib/google-calendar/da-calendar-sync';
import { followDirectApplicationsOnGoogleSoon, syncDirectApplicationsToAdminCalendar } from '../../../lib/calendar/directApplicationAdminCalendar';

/**
 * POST /api/admin/da-sync-calendar
 *
 * 1. Every confirmed application of a class starting today or later is put on the TMS Admin Calendar;
 *    the learners then go on their class's Google Calendar event in the background.
 * 2. A cancelled application still marked on Google Calendar is taken off the class's event.
 * Google Calendar is only written, never read to decide what is on the calendar.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  try {
    // ── Phase 1: the Admin Calendar, then Google ──
    const rows = await pool.query(`
      SELECT da.id::text AS id, da.trainee_email, da.course_run_id, da.enrolment_id, da.calendar_added
        FROM da_application da
        LEFT JOIN course_run cr ON da.course_run_id = cr.course_run_id
       WHERE NULLIF(TRIM(da.trainee_email), '') IS NOT NULL
         AND (LOWER(TRIM(da.application_status)) = 'confirm application' OR LOWER(TRIM(da.application_status)) LIKE 'confirmed%')
         AND COALESCE(cr.start_date, da.course_start_date)::date >= (NOW() AT TIME ZONE 'Asia/Singapore')::date
    `);
    const results = await syncDirectApplicationsToAdminCalendar(rows.rows);
    const shown = new Set(results.filter((r) => r.success).map((r) => r.id));
    const matched = shown.size;
    followDirectApplicationsOnGoogleSoon(rows.rows.filter((r) => shown.has(r.id)));

    // ── Phase 2: Take cancelled applications off the class's Google event ──
    const cancelledRows = await pool.query(`
      SELECT da.id, da.application_id, da.trainee_email, da.course_title,
             da.course_run_id, da.course_start_date
      FROM da_application da
      WHERE da.calendar_added = true
        AND LOWER(COALESCE(da.application_status, '')) = 'cancelled'
        AND da.trainee_email IS NOT NULL AND da.trainee_email <> ''
    `);

    let removed = 0;
    for (const row of cancelledRows.rows) {
      try {
        // Resolve course_run UUID
        const crRes = await pool.query(
          `SELECT id FROM course_run WHERE course_run_id = $1 LIMIT 1`,
          [row.course_run_id]
        );
        const courseRunUuid = crRes.rows[0]?.id || row.course_run_id;

        const removeResult = await removeDaLearnerFromCalendar(
          row.trainee_email,
          courseRunUuid,
          row.course_title,
          row.course_start_date
        );

        // Untick regardless (if the app is cancelled, CAL should be false)
        await pool.query(
          `UPDATE da_application SET calendar_added = false, updated_at = NOW() WHERE id = $1`,
          [row.id]
        );

        if (removeResult.removedFrom > 0) {
          removed++;
          console.log(`🗑️ [da-sync-calendar] Removed cancelled learner ${row.trainee_email} from ${removeResult.removedFrom} event(s)`);
        }
      } catch (err) {
        console.error(`⚠️ [da-sync-calendar] Failed to clean up ${row.trainee_email}:`, err);
      }
    }

    console.log(`✅ [da-sync-calendar] Checked ${rows.rows.length}, on the Admin Calendar ${matched}, cancelled cleanup: ${cancelledRows.rows.length} checked, ${removed} removed`);
    return res.status(200).json({
      success: true,
      checked: rows.rows.length,
      matched,
      cancelledCleanup: { checked: cancelledRows.rows.length, removed },
    });
  } catch (err) {
    console.error('❌ da-sync-calendar error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
