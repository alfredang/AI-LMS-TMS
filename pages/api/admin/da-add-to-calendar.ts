import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { followDirectApplicationsOnGoogleSoon, syncDirectApplicationsToAdminCalendar } from '../../../lib/calendar/directApplicationAdminCalendar';

/**
 * POST /api/admin/da-add-to-calendar { applicationIds: string[] }
 *
 * Puts the chosen Direct Applications on the TMS Admin Calendar, then the learners go on their
 * class's Google Calendar event in the background (lib/calendar/directApplicationAdminCalendar.ts).
 * Returns one result per application: { id, success, error? }.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const { applicationIds } = req.body || {};
  if (!Array.isArray(applicationIds) || applicationIds.length === 0) {
    return res.status(400).json({ success: false, error: 'applicationIds array is required' });
  }

  try {
    const { rows } = await pool.query(
      `SELECT da.id::text AS id, da.trainee_email, da.course_run_id, da.enrolment_id, da.calendar_added
         FROM da_application da
        WHERE da.id = ANY($1::uuid[])
          AND LOWER(COALESCE(da.application_status, '')) NOT IN ('cancelled', 'rejected', 'failed')`,
      [applicationIds]
    );
    const results = await syncDirectApplicationsToAdminCalendar(rows);
    const shown = new Set(results.filter((r) => r.success).map((r) => r.id));
    followDirectApplicationsOnGoogleSoon(rows.filter((r) => shown.has(r.id)));
    return res.status(200).json({ success: true, results });
  } catch (err) {
    console.error('❌ da-add-to-calendar error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
