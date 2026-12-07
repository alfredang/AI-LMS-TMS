import { withAuth, type AuthedApiRequest } from '@lib/auth/withAuth';
import { requireCourseRunTrainer } from '@lib/auth/courseRunAccess';
import type { NextApiRequest, NextApiResponse } from 'next';
import { getWhatsappGroupLink, normaliseWhatsappGroupLink, setWhatsappGroupLink } from '../../../lib/class/whatsappGroup';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Class page → WhatsApp Group (lib/class/whatsappGroup.ts).
 * GET  ?courseRunId=<course_run.id>   → { link }
 * POST { courseRunId, link }          → { link }   ('' removes it)
 * Only the class's assigned trainers and staff. Learners get the link on the check-in form after
 * they check in (pages/api/public/attendance-checkin.ts).
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  const courseRunId = String((req.method === 'GET' ? req.query.courseRunId : req.body?.courseRunId) || '').trim();
  if (!UUID_RE.test(courseRunId)) return res.status(400).json({ success: false, error: 'courseRunId is required' });
  if (!(await requireCourseRunTrainer((req as AuthedApiRequest).authUser!, res, courseRunId))) return;

  try {
    if (req.method === 'GET') {
      return res.status(200).json({ success: true, link: await getWhatsappGroupLink(courseRunId) });
    }
    if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });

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

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer'] });
