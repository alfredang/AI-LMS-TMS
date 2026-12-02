import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { findQuiz, markQuiz, UUID_RE } from '../../../lib/quiz/quizRules';
import { ensureQuizAttemptClassColumn, inferQuizClass, isQuizClassMember } from '../../../lib/quiz/quizAttemptClass';

/**
 * POST /api/courses/submit-quiz
 *
 * Body: {
 *   userId: string;       // the learner's app_user.id
 *   courseId: string;     // course.id (uuid)
 *   quizId: string;       // resource_link.id (string) — identifies the quiz
 *   answers: Record<string, number>; // { questionId: selectedOptionIndex }
 *   courseRunId?: string; // course_run.id (uuid) of the class the quiz is taken in
 * }
 *
 * The server resolves the quiz definition from course.resource_links, marks the
 * answers and inserts a row into quiz_attempt against the class. With a courseRunId
 * the learner must be a member of that class (classMemberSql), else 403; without one
 * (older clients) the learner's current class of the course is used, if any.
 *
 * Returns the score + total + per-question breakdown: whether each answer was right,
 * the correct option (index and text) and the trainer's explanation. The answer key
 * is never sent before this point, so the client cannot mark or fake a score.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const { userId, courseId, quizId, answers, courseRunId: rawRunId } = req.body || {};

  if (typeof userId !== 'string' || !userId) {
    return res.status(400).json({ success: false, error: 'userId is required' });
  }
  if (typeof courseId !== 'string' || !courseId) {
    return res.status(400).json({ success: false, error: 'courseId is required' });
  }
  if (typeof quizId !== 'string' || !quizId) {
    return res.status(400).json({ success: false, error: 'quizId is required' });
  }
  if (!answers || typeof answers !== 'object') {
    return res.status(400).json({ success: false, error: 'answers object is required' });
  }
  const requestedRunId = typeof rawRunId === 'string' ? rawRunId.trim() : '';
  if (requestedRunId && !UUID_RE.test(requestedRunId)) {
    return res.status(400).json({ success: false, error: 'courseRunId must be a class id' });
  }
  // An attempt is always recorded against the signed-in user; only staff and
  // machine callers may record one for somebody else.
  const authUser = (req as AuthedApiRequest).authUser;
  const isStaff = !!authUser && (authUser.isService || ['admin', 'trainingProvider', 'trainer', 'developer'].some((r) => authUser.roles.has(r)));
  if (authUser && !isStaff && authUser.id !== userId) {
    return res.status(403).json({ success: false, error: 'Forbidden' });
  }

  try {
    // Load the quiz definition from the course row
    const courseRes = await pool.query(
      `SELECT resource_links FROM course WHERE id = $1 LIMIT 1`,
      [courseId]
    );
    if (courseRes.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Course not found' });
    }

    const quiz = findQuiz(courseRes.rows[0].resource_links, quizId);
    if (!quiz) {
      return res.status(404).json({ success: false, error: 'Quiz not found on this course' });
    }
    if (!Array.isArray(quiz.questions) || quiz.questions.length === 0) {
      return res.status(400).json({ success: false, error: 'This quiz has no questions configured' });
    }

    // The class the attempt counts for.
    let courseRunId: string | null = null;
    if (requestedRunId) {
      if (!(await isQuizClassMember(userId, courseId, requestedRunId))) {
        return res.status(403).json({
          success: false,
          error: 'You are not a learner in this class, so the quiz score cannot be recorded.',
        });
      }
      courseRunId = requestedRunId;
    } else {
      courseRunId = await inferQuizClass(userId, courseId);
    }

    // Mark server-side
    const { score, total, breakdown } = markQuiz(quiz.questions, answers);

    // Persist the attempt
    await ensureQuizAttemptClassColumn();
    const insertRes = await pool.query(
      `INSERT INTO quiz_attempt (user_id, course_id, quiz_id, score, total, answers, course_run_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, completed_at`,
      [userId, courseId, quizId, score, total, JSON.stringify(answers), courseRunId]
    );
    const row = insertRes.rows[0];

    console.log(`📝 [submit-quiz] user=${userId.slice(0, 8)} course=${courseId.slice(0, 8)} run=${courseRunId ? courseRunId.slice(0, 8) : '-'} quiz=${quizId} score=${score}/${total}`);

    return res.status(200).json({
      success: true,
      attemptId: row.id,
      completedAt: row.completed_at,
      courseRunId,
      score,
      total,
      breakdown,
    });
  } catch (err) {
    console.error('❌ submit-quiz error:', err);
    return res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : 'Internal server error',
    });
  }
}

export default withAuth(handler);
