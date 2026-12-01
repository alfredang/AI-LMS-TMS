import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { loadQuiz, scoreAndSave } from '../../../lib/quiz/quizAccess';

/**
 * POST /api/courses/submit-quiz
 *
 * Body: {
 *   userId: string;       // the learner's app_user.id
 *   courseId: string;     // course.id (uuid)
 *   quizId: string;       // resource_link.id (string) — identifies the quiz
 *   answers: Record<string, number>; // { questionId: selectedOptionIndex }
 * }
 *
 * The server resolves the quiz definition from course.resource_links,
 * scores the answers, and inserts a row into quiz_attempt. Returns the
 * final score + total + per-question correctness breakdown so the
 * client can show a summary immediately after submission.
 *
 * Scoring is done server-side so the client can't fake a high score.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const { userId, courseId, quizId, answers } = req.body || {};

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
  // An attempt is always recorded against the signed-in user; only staff and
  // machine callers may record one for somebody else.
  const authUser = (req as AuthedApiRequest).authUser;
  const isStaff = !!authUser && (authUser.isService || ['admin', 'trainingProvider', 'trainer', 'developer'].some((r) => authUser.roles.has(r)));
  if (authUser && !isStaff && authUser.id !== userId) {
    return res.status(403).json({ success: false, error: 'Forbidden' });
  }

  try {
    const quiz = await loadQuiz(courseId, quizId);
    if (!quiz) {
      return res.status(404).json({ success: false, error: 'Quiz not found on this course' });
    }
    if (quiz.questions.length === 0) {
      return res.status(400).json({ success: false, error: 'This quiz has no questions configured' });
    }
    const result = await scoreAndSave(userId, quiz, answers);
    console.log(`📝 [submit-quiz] user=${userId.slice(0, 8)} course=${courseId.slice(0, 8)} quiz=${quizId} score=${result.score}/${result.total}`);
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    console.error('❌ submit-quiz error:', err);
    return res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : 'Internal server error',
    });
  }
}

export default withAuth(handler);
