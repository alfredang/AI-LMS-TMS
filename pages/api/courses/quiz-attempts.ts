import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { UUID_RE } from '../../../lib/quiz/quizRules';
import { ensureQuizAttemptClassColumn } from '../../../lib/quiz/quizAttemptClass';

const STAFF_ROLES = ['admin', 'trainingProvider', 'trainer', 'developer'];

/**
 * GET /api/courses/quiz-attempts?userId=...&courseId=...[&courseRunId=...]
 *
 * Returns every quiz attempt the given learner has made on the given
 * course, most recent first. Used by the Course Detail view to render
 * "Last: 7/10" next to each Quiz resource. With courseRunId (course_run.id),
 * only the attempts taken in that class.
 *
 * A learner may read only their own attempts; trainers, staff and machine
 * callers may read any learner's.
 *
 * If multiple attempts exist for the same quiz, the client should use
 * the first row returned (highest completed_at) as the "latest" score.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const userId = typeof req.query.userId === 'string' ? req.query.userId : '';
  const courseId = typeof req.query.courseId === 'string' ? req.query.courseId : '';
  const courseRunId = typeof req.query.courseRunId === 'string' ? req.query.courseRunId.trim() : '';

  if (!userId || !courseId) {
    return res.status(400).json({ success: false, error: 'userId and courseId are required' });
  }
  if (courseRunId && !UUID_RE.test(courseRunId)) {
    return res.status(400).json({ success: false, error: 'courseRunId must be a class id' });
  }

  const user = (req as AuthedApiRequest).authUser!;
  const mayReadOthers = user.isService || STAFF_ROLES.some((r) => user.roles.has(r));
  if (!mayReadOthers && user.id !== userId) {
    return res.status(403).json({ success: false, error: 'Forbidden' });
  }

  try {
    await ensureQuizAttemptClassColumn();
    const r = await pool.query(
      `SELECT id, quiz_id, course_run_id, score, total, answers, completed_at
       FROM quiz_attempt
       WHERE user_id = $1 AND course_id = $2${courseRunId ? ' AND course_run_id = $3' : ''}
       ORDER BY completed_at DESC`,
      courseRunId ? [userId, courseId, courseRunId] : [userId, courseId]
    );
    return res.status(200).json({ success: true, data: r.rows });
  } catch (err) {
    console.error('❌ quiz-attempts error:', err);
    return res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : 'Internal server error',
    });
  }
}

export default withAuth(handler);
