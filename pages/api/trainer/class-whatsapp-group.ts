import { withAuth, type AuthedApiRequest } from '@lib/auth/withAuth';
import { isAssignedTrainer, isStaff, requireCourseRunTrainer } from '@lib/auth/courseRunAccess';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { classMemberSql } from '../../../lib/enrolment/classMembership';
import { ensureClassMembershipTables } from '../../../lib/enrolment/classMembershipTables';
import { getWhatsappGroupLink, normaliseWhatsappGroupLink, setWhatsappGroupLink } from '../../../lib/class/whatsappGroup';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Class page → WhatsApp Group (lib/class/whatsappGroup.ts).
 * GET  ?courseRunId=<course_run.id>   → { link }   the class's trainers, staff and its learners
 *                                                    (class members, lib/enrolment/classMembership)
 * POST { courseRunId, link }          → { link }   ('' removes it) the class's trainers and staff only
 * Learners see it on their class page, and on the check-in form after their first check-in on
 * Day 1 (pages/api/public/attendance-checkin.ts).
 */

/** A learner who is a member of the class (the same rule as the learner's class list). */
async function isClassMember(userId: string, courseRunId: string): Promise<boolean> {
  await ensureClassMembershipTables();
  const r = await pool.query(
    `SELECT 1 FROM enrollment e WHERE e.user_id = $1 AND e.course_run_id = $2 AND ${classMemberSql('e')} LIMIT 1`,
    [userId, courseRunId]
  );
  return (r.rowCount ?? 0) > 0;
}
async function handler(req: NextApiRequest, res: NextApiResponse) {
  const courseRunId = String((req.method === 'GET' ? req.query.courseRunId : req.body?.courseRunId) || '').trim();
  if (!UUID_RE.test(courseRunId)) return res.status(400).json({ success: false, error: 'courseRunId is required' });
  const user = (req as AuthedApiRequest).authUser!;

  try {
    if (req.method === 'GET') {
      const allowed = isStaff(user)
        || (user.roles.has('trainer') && await isAssignedTrainer(user.id, courseRunId))
        || (user.roles.has('learner') && await isClassMember(user.id, courseRunId));
      if (!allowed) return res.status(403).json({ success: false, error: 'You are not on this class' });
      return res.status(200).json({ success: true, link: await getWhatsappGroupLink(courseRunId) });
    }
    if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
    if (!(await requireCourseRunTrainer(user, res, courseRunId))) return;

    const parsed = normaliseWhatsappGroupLink(String(req.body?.link ?? ''));
    if (!parsed.ok) return res.status(400).json({ success: false, error: parsed.error });
    if (!(await setWhatsappGroupLink(courseRunId, parsed.link))) {
      return res.status(404).json({ success: false, error: 'Class not found' });
    }
    return res.status(200).json({ success: true, link: parsed.link || null });
  } catch (err: any) {
    console.error('[class-whatsapp-group] failed:', err?.message);
    return res.status(500).json({ success: false, error: 'Could not save the WhatsApp group link' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer', 'learner'] });
