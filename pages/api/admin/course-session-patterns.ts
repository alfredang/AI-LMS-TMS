import type { NextApiRequest, NextApiResponse } from 'next';
import { withAuth } from '@lib/auth/withAuth';
import pool from '@lib/db';
import { fetchSsgSessions } from '@lib/ssg/syncRunSessions';
import { resolveCourseIdByCode } from '@lib/courseCode';
import { referencePattern, type SessionPattern } from '@lib/class/manualSessionPattern';

export async function courseSessionPatterns(code: string, app?: string) {
  const id = await resolveCourseIdByCode(code);
  if (!id) return [];
  const { rows } = await pool.query(`
    SELECT cr.course_run_id, cr.start_date::text, cr.end_date::text,
      json_agg(json_build_object('startDate', s.start_date, 'endDate', s.end_date,
        'startTime', s.start_time, 'endTime', s.end_time, 'modeOfTraining', s.mode_of_training)
        ORDER BY s.start_date, s.start_time) AS sessions
    FROM course_run cr JOIN course_session s ON s.course_run_id = cr.id
    WHERE cr.course_id = $1 AND cr.is_deleted IS NOT TRUE AND s.deleted IS NOT TRUE
      AND cr.class_status IS DISTINCT FROM 'Cancelled' AND cr.course_run_id ~ '^[0-9]+$'
    GROUP BY cr.id
    ORDER BY cr.start_date DESC, cr.course_run_id DESC`, [id]);
  const patterns = new Map<string, SessionPattern>();
  for (const row of rows) {
    const pattern = referencePattern(row.course_run_id, row.start_date, row.end_date, row.sessions);
    if (!pattern) continue;
    const key = pattern.days + '/' + pattern.evening;
    if (!patterns.has(key)) patterns.set(key, pattern);
  }
  // Empty runs are not necessarily synced into course_session. Check SSG before asking for manual input.
  if (!patterns.size && /^TGS-\d+$/.test(code)) {
    const candidates = await pool.query(`
      SELECT course_run_id, start_date::text, end_date::text FROM course_run
      WHERE course_id = $1 AND is_deleted IS NOT TRUE AND class_status IS DISTINCT FROM 'Cancelled'
        AND course_run_id ~ '^[0-9]+$'
      ORDER BY abs(start_date::date - CURRENT_DATE), course_run_id DESC LIMIT 3`, [id]);
    let failed = false;
    for (const run of candidates.rows) {
      const live = await fetchSsgSessions(run.course_run_id, code, app).catch(() => null);
      if (!live?.ok || !Array.isArray(live.sessions)) { failed = true; continue; }
      const rows = live.sessions.filter(s => s && s.deleted !== true && s.deleted !== 'true')
        .map(s => ({ ...s, modeOfTraining: s.modeOfTraining?.code ?? s.modeOfTraining }))
        .sort((a, b) => (String(a.startDate) + a.startTime).localeCompare(String(b.startDate) + b.startTime));
      const pattern = referencePattern(run.course_run_id, run.start_date, run.end_date, rows);
      if (pattern) return [pattern];
    }
    if (failed) throw new Error('SSG lookup unavailable');
  }
  return [...patterns.values()];
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const code = typeof req.query.courseCode === 'string' ? req.query.courseCode.trim().toUpperCase() : '';
  if (!code || code.length > 100) return res.status(400).json({ error: 'Provide a course code.' });
  try {
    const app = req.headers['x-ssg-app'];
    return res.json({ patterns: await courseSessionPatterns(code, typeof app === 'string' ? app : undefined) });
  } catch {
    return res.status(500).json({ error: 'Could not check other class runs.' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'finance', 'developer'] });
