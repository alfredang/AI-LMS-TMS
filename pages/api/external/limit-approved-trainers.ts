import type { NextApiRequest, NextApiResponse } from 'next';
import { withAuth } from '@lib/auth/withAuth';
import { limitApprovedTrainers } from '../../../lib/trainers/limitApprovedTrainers';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Take the approved trainers ranked 9 and above off a course (user rule, 2026-12-25; rule and backup:
 * lib/trainers/limitApprovedTrainers.ts). No job calls this.
 *
 * POST { courseId | allCourses: true, dryRun?: boolean }   dryRun defaults to TRUE: lists who would go.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const courseId = String(req.body?.courseId || '').trim();
  if (courseId ? !UUID_RE.test(courseId) : req.body?.allCourses !== true) {
    return res.status(400).json({ success: false, error: 'courseId, or allCourses: true, is required' });
  }
  const dryRun = req.body?.dryRun !== false;
  try {
    const courses = await limitApprovedTrainers({ courseId: courseId || undefined, dryRun });
    return res.status(200).json({ success: true, dryRun, courses, removed: courses.reduce((n, c) => n + c.removed.length, 0) });
  } catch (e) {
    console.error('[limit-approved-trainers] failed:', e instanceof Error ? e.message : e);
    return res.status(500).json({ success: false, error: 'Could not limit the approved trainers' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider'] });
