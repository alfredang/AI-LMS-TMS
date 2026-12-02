import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { issueTicket, loadQuiz, ticketClass, TICKET_HOURS } from '../../../lib/quiz/quizAccess';

/**
 * POST /api/courses/quiz-ticket  { courseId, quizId, courseRunId? }
 *
 * The learner's personal quiz QR code: issues a ticket for the signed-in user, which
 * the class page puts in the QR link (/quiz/<courseId>/<quizId>?t=<ticket>). The learner
 * scans their own code, the phone needs no sign-in, and the score is saved to their
 * account, against the class (courseRunId) when they are a member of it. Good for TICKET_HOURS.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const user = (req as AuthedApiRequest).authUser!;
  if (user.isService) return res.status(400).json({ success: false, error: 'A quiz ticket belongs to a signed-in learner' });
  const courseId = String(req.body?.courseId || '');
  const quizId = String(req.body?.quizId || '');
  try {
    const quiz = await loadQuiz(courseId, quizId);
    if (!quiz) return res.status(404).json({ success: false, error: 'Quiz not found' });
    const courseRunId = await ticketClass(user.id, courseId, req.body?.courseRunId);
    const t = await issueTicket({ userId: user.id, courseId, quizId, source: 'personal', courseRunId });
    return res.status(200).json({ success: true, t, expiresInHours: TICKET_HOURS });
  } catch (err: any) {
    console.error('❌ quiz-ticket error:', err?.message);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
}

export default withAuth(handler);
