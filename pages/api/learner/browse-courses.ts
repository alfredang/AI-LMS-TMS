import type { NextApiRequest, NextApiResponse } from 'next';
import { withAuth, type AuthedApiRequest } from '@lib/auth/withAuth';
import { loadBrowseCourses } from '@lib/learner/browseCourses';

/**
 * GET /api/learner/browse-courses
 * Active WSQ / CASL / IBF courses with their upcoming SSG course runs, plus the
 * caller's favourites, upcoming/attended courses and KPIs. The learner is always
 * the signed-in user (never a query parameter).
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  const user = (req as AuthedApiRequest).authUser;
  try {
    const data = await loadBrowseCourses(user && !user.isService ? user.id : null);
    return res.status(200).json({ success: true, ...data });
  } catch (error) {
    console.error('browse-courses failed:', error);
    return res.status(500).json({ success: false, error: 'Failed to load courses' });
  }
}

export default withAuth(handler);
