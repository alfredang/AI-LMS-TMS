import type { NextApiResponse } from 'next';
import { withAuth, AuthedApiRequest } from '../../../lib/auth/withAuth';
import { loadBrowseCourses, setCourseFavourite } from '../../../lib/learner/browseCourses';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The signed-in learner's starred (favourite) courses for the mobile apps — the
 * same favourites as Browse Courses on the web (`learner_course_favourite`).
 *
 * GET  /api/mobile/favourites → { favourites: [...] }, newest course code first:
 *      title, code, type, duration, funding badges and validity, the next upcoming
 *      classes (with the MySkillsFuture apply link when open) and the links to
 *      register on the website or apply on MySkillsFuture.
 * POST /api/mobile/favourites { courseID, starred } → { courseID, starred }
 *
 * The account comes from the session only, never from the request.
 */
export default withAuth(async (req: AuthedApiRequest, res: NextApiResponse) => {
  const user = req.authUser!;
  if (user.isService) return res.status(403).end();

  if (req.method === 'POST') {
    const { courseID, starred } = (req.body || {}) as { courseID?: unknown; starred?: unknown };
    if (typeof courseID !== 'string' || !UUID_RE.test(courseID) || typeof starred !== 'boolean') {
      return res.status(400).json({ error: 'courseID and starred (true/false) are required.' });
    }
    try {
      const ok = await setCourseFavourite(user.id, courseID, starred);
      if (!ok) return res.status(404).json({ error: 'This course was not found.' });
      return res.json({ courseID, starred });
    } catch {
      return res.status(500).json({ error: 'Your starred courses could not be updated. Please try again.' });
    }
  }

  if (req.method !== 'GET') return res.status(405).end();
  try {
    const { courses } = await loadBrowseCourses(user.id);
    const favourites = courses
      .filter((c) => c.isFavourite)
      .map((c) => ({
        courseID: c.id,
        title: c.title,
        code: c.courseCode,
        type: c.courseType,
        durationHours: c.totalHours,
        days: c.numOfDays,
        attended: c.attended,
        active: c.active,
        funding: c.fundingBadges.map((b) => b.label),
        fundingValidTo: c.fundingValidity.to,
        fundingValidityState: c.fundingValidity.state,
        upcomingClasses: c.upcomingRuns.slice(0, 5).map((r) => ({
          runCode: r.courseRunId,
          startDate: r.startDate,
          endDate: r.endDate,
          classType: r.classType,
          enrolled: r.enrolled,
          applyURL: r.ssgApplyUrl,
        })),
        upcomingClassCount: c.upcomingRuns.length,
        websiteURL: c.websiteUrl,
        ssgURL: c.ssgUrl,
      }));
    return res.json({ favourites });
  } catch {
    return res.status(500).json({ error: 'Your starred courses could not be loaded. Please try again.' });
  }
}, { roles: ['learner', 'trainer'] });
