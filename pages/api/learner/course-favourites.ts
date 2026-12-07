import type { NextApiRequest, NextApiResponse } from 'next';
import { withAuth, type AuthedApiRequest } from '@lib/auth/withAuth';
import { setCourseFavourite } from '@lib/learner/browseCourses';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/learner/course-favourites  { courseId, favourite: boolean }
 * Stars or un-stars a course for the signed-in user (Browse Courses).
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  const user = (req as AuthedApiRequest).authUser;
  if (!user || user.isService) {
    return res.status(403).json({ success: false, error: 'Favourites belong to a signed-in learner' });
  }
  const { courseId, favourite } = (req.body || {}) as { courseId?: unknown; favourite?: unknown };
  if (typeof courseId !== 'string' || !UUID_RE.test(courseId) || typeof favourite !== 'boolean') {
    return res.status(400).json({ success: false, error: 'courseId (uuid) and favourite (boolean) are required' });
  }
  try {
    const ok = await setCourseFavourite(user.id, courseId, favourite);
    if (!ok) return res.status(404).json({ success: false, error: 'Course not found' });
    return res.status(200).json({ success: true, courseId, favourite });
  } catch (error) {
    console.error('course-favourites failed:', error);
    return res.status(500).json({ success: false, error: 'Failed to update favourite' });
  }
}

export default withAuth(handler, { roles: ['learner'] });
