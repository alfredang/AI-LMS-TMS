import { withAuth, type AuthedApiRequest } from '@lib/auth/withAuth';
import { isStaff } from '@lib/auth/courseRunAccess';
import type { NextApiRequest, NextApiResponse } from 'next';
import { getUploadFormats, setUploadFormats } from '../../../lib/assessment/uploadFormats';
import { validateFormats } from '../../../lib/assessment/uploadFormatRule';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The file formats learners may upload for an assessment (lib/assessment/uploadFormatRule.ts).
 * GET  ?courseId=              → { formats }   any signed-in user of the roles below
 * POST { courseId, formats }   → { formats }   staff only (course editor → Course Settings)
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  const courseId = String((req.method === 'GET' ? req.query.courseId : req.body?.courseId) || '').trim();
  if (!UUID_RE.test(courseId)) return res.status(400).json({ success: false, error: 'courseId is required' });

  try {
    if (req.method === 'GET') {
      const formats = await getUploadFormats(courseId);
      if (!formats) return res.status(404).json({ success: false, error: 'Course not found' });
      return res.status(200).json({ success: true, formats });
    }

    if (!isStaff((req as AuthedApiRequest).authUser!)) {
      return res.status(403).json({ success: false, error: 'Only staff can change the upload formats' });
    }
    const parsed = validateFormats(req.body?.formats);
    if (!parsed.ok) return res.status(400).json({ success: false, error: parsed.error });
    if (!(await setUploadFormats(courseId, parsed.formats))) {
      return res.status(404).json({ success: false, error: 'Course not found' });
    }
    return res.status(200).json({ success: true, formats: parsed.formats });
  } catch (err: any) {
    console.error('[assessment-upload-formats] failed:', err?.message);
    return res.status(500).json({ success: false, error: 'Could not load or save the upload formats' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer', 'learner'] });
