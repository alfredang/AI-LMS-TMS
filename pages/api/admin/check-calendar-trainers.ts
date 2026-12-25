import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { adminCalendarRuns } from '../../../lib/calendar/adminCalendarSync';

/**
 * POST /api/admin/check-calendar-trainers
 *
 * Checks every current and upcoming class against the TMS Admin Calendar: is it shown there with a
 * trainer assigned? Writes the answer to course_run.trainer_in_calendar, the Cal column of Upcoming
 * Classes. Google Calendar is not read (user rule, 2026-12-25: the Admin Calendar drives, Google follows).
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  try {
    await pool.query('ALTER TABLE course_run ADD COLUMN IF NOT EXISTS trainer_in_calendar BOOLEAN');
    const { rows } = await pool.query<{ id: string }>(`
      SELECT id::text AS id FROM course_run
       WHERE is_deleted IS NOT TRUE
         AND COALESCE(end_date, start_date)::date >= (NOW() AT TIME ZONE 'Asia/Singapore')::date`);
    const states = await adminCalendarRuns(rows.map((r) => r.id));
    const runs = rows.map((r) => states.get(r.id)).filter((r): r is NonNullable<typeof r> => !!r);
    const withTrainer = runs.filter((r) => r.shown && r.hasTrainer).map((r) => r.uuid);
    // updated_at is left alone: a check is not a change to the class.
    await pool.query(`
      UPDATE course_run SET trainer_in_calendar = (id::text = ANY($1::text[]))
       WHERE id::text = ANY($2::text[])
         AND trainer_in_calendar IS DISTINCT FROM (id::text = ANY($1::text[]))`,
      [withTrainer, runs.map((r) => r.uuid)]);

    const onCalendar = runs.filter((r) => r.shown).length;
    return res.status(200).json({
      success: true,
      totalProcessed: runs.length,
      onAdminCalendar: onCalendar,
      trainerInCalendar: withTrainer.length,
      trainerNotInCalendar: onCalendar - withTrainer.length,
    });
  } catch (err) {
    console.error('❌ check-calendar-trainers error:', err);
    return res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : 'Internal server error',
    });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
