import { withAuth, type AuthedApiRequest } from '@lib/auth/withAuth';
import { isStaff } from '@lib/auth/courseRunAccess';
import type { NextApiRequest, NextApiResponse } from 'next';
import { getSoftwareDownloads, setSoftwareDownloads } from '../../../lib/course/softwareDownloads';
import { validateSoftwareDownloads } from '../../../lib/course/softwareDownloadRule';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Class page → Software Download (lib/course/softwareDownloadRule.ts).
 * GET  ?courseId=               → { software }   any signed-in user of the roles below
 * POST { courseId, software }   → { software }   staff only (course editor → Course Settings); [] clears it
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  const courseId = String((req.method === 'GET' ? req.query.courseId : req.body?.courseId) || '').trim();
  if (!UUID_RE.test(courseId)) return res.status(400).json({ success: false, error: 'courseId is required' });

  try {
    if (req.method === 'GET') {
      const software = await getSoftwareDownloads(courseId);
      if (!software) return res.status(404).json({ success: false, error: 'Course not found' });
      return res.status(200).json({ success: true, software });
    }

    if (!isStaff((req as AuthedApiRequest).authUser!)) {
      return res.status(403).json({ success: false, error: 'Only staff can change the software list' });
    }
    const parsed = validateSoftwareDownloads(req.body?.software);
    if (!parsed.ok) return res.status(400).json({ success: false, error: parsed.error });
    if (!(await setSoftwareDownloads(courseId, parsed.software))) {
      return res.status(404).json({ success: false, error: 'Course not found' });
    }
    return res.status(200).json({ success: true, software: parsed.software });
  } catch (err: any) {
    console.error('[software-downloads] failed:', err?.message);
    return res.status(500).json({ success: false, error: 'Could not load or save the software list' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer', 'learner'] });
