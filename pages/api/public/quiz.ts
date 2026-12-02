import type { NextApiRequest, NextApiResponse } from 'next';
import { limited } from '../../../lib/android/auth';
import {
  findCourseLearnerByEmail, issueTicket, latestAttempt, learnerQuiz, loadQuiz, readTicket, scoreAndSave, ticketClass,
  userFullName, UUID_RE,
} from '../../../lib/quiz/quizAccess';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NOT_FOUND = 'This quiz is no longer available. Ask your trainer for the latest QR code.';
const EXPIRED = 'This quiz link has expired. Scan the QR code again.';

/**
 * PUBLIC: the /quiz/<courseId>/<quizId> page on a phone that is not signed in.
 * Every attempt is saved to a learner account (see lib/quiz/quizAccess.ts).
 *
 * GET  ?courseId=&quizId=                         → quiz title and question count (for the name + email form)
 * GET  ?t=<ticket>                                → the quiz (no answer key), the learner it belongs to, their last score
 * POST { action:'identify', courseId, quizId, name, email, courseRunId? }
 *                                                 → a ticket for the learner whose email that is, among the
 *                                                   learners of this course's classes
 * POST { action:'submit', t, answers }            → marks the answers and saves them to the ticket's learner, against
 *                                                   their class (so the trainer sees the score on the class page)
 *
 * Rate limited per IP (generous: a class shares the venue Wi-Fi) and per email.
 */
function clientIp(req: NextApiRequest): string {
  const fwd = req.headers['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd || '').split(',')[0].trim();
  return first || req.socket?.remoteAddress || 'unknown';
}

async function quizPayload(userId: string, courseId: string, quizId: string, courseRunId?: string | null) {
  const quiz = await loadQuiz(courseId, quizId);
  if (!quiz) return null;
  return {
    quiz: learnerQuiz(quiz),
    learner: { name: (await userFullName(userId)) || '' },
    previous: await latestAttempt(userId, courseId, quizId, courseRunId),
  };
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET') {
      if (req.query.t) {
        const ticket = await readTicket(req.query.t);
        if (!ticket) return res.status(401).json({ success: false, error: EXPIRED, expired: true });
        const p = await quizPayload(ticket.userId, ticket.courseId, ticket.quizId, ticket.courseRunId);
        if (!p) return res.status(404).json({ success: false, error: NOT_FOUND });
        return res.status(200).json({ success: true, ...p });
      }
      const courseId = String(req.query.courseId || '');
      const quizId = String(req.query.quizId || '');
      const quiz = UUID_RE.test(courseId) ? await loadQuiz(courseId, quizId) : null;
      if (!quiz) return res.status(404).json({ success: false, error: NOT_FOUND });
      return res.status(200).json({
        success: true,
        quiz: { title: quiz.title, courseTitle: quiz.courseTitle, questionCount: quiz.questions.length },
      });
    }

    if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
    const action = req.body?.action;

    if (action === 'identify') {
      const courseId = String(req.body?.courseId || '');
      const quizId = String(req.body?.quizId || '');
      const name = String(req.body?.name || '').replace(/\s+/g, ' ').trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const fieldErrors: Record<string, string> = {};
      if (name.length < 2 || name.length > 200) fieldErrors.name = 'Enter your full name.';
      if (!EMAIL_RE.test(email) || email.length > 320) fieldErrors.email = 'Enter a valid email address.';
      if (Object.keys(fieldErrors).length) {
        return res.status(400).json({ success: false, error: 'Please correct the highlighted fields.', fieldErrors });
      }
      if (await limited(`quiz-identify:ip:${clientIp(req)}`, 300, 60)
        || await limited(`quiz-identify:email:${courseId}:${email}`, 15, 60)) {
        res.setHeader('Retry-After', '3600');
        return res.status(429).json({ success: false, error: 'Too many attempts. Please try again later or ask your trainer.' });
      }
      const quiz = UUID_RE.test(courseId) ? await loadQuiz(courseId, quizId) : null;
      if (!quiz) return res.status(404).json({ success: false, error: NOT_FOUND });
      const learner = await findCourseLearnerByEmail(courseId, email);
      if (!learner) {
        return res.status(404).json({
          success: false,
          error: 'We could not find a learner in this course with that email. Use the email you registered for the class with, or ask your trainer.',
          fieldErrors: { email: 'No learner in this course has this email.' },
        });
      }
      const courseRunId = await ticketClass(learner.id, courseId, req.body?.courseRunId);
      const t = await issueTicket({ userId: learner.id, courseId, quizId, source: 'shared', courseRunId }, name);
      return res.status(200).json({
        success: true,
        t,
        quiz: learnerQuiz(quiz),
        learner: { name: learner.fullName },
        previous: await latestAttempt(learner.id, courseId, quizId, courseRunId),
      });
    }

    if (action === 'submit') {
      const ticket = await readTicket(req.body?.t);
      if (!ticket) return res.status(401).json({ success: false, error: EXPIRED, expired: true });
      const answers = req.body?.answers;
      if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
        return res.status(400).json({ success: false, error: 'answers object is required' });
      }
      if (await limited(`quiz-submit:${ticket.userId}:${ticket.quizId}`, 30, 60)) {
        return res.status(429).json({ success: false, error: 'Too many submissions. Please try again later.' });
      }
      const quiz = await loadQuiz(ticket.courseId, ticket.quizId);
      if (!quiz) return res.status(404).json({ success: false, error: NOT_FOUND });
      if (quiz.questions.length === 0) return res.status(400).json({ success: false, error: 'This quiz has no questions configured' });
      const result = await scoreAndSave(ticket.userId, quiz, answers, ticket.courseRunId);
      console.log(`📝 [public quiz] user=${ticket.userId.slice(0, 8)} quiz=${quiz.id} via ${ticket.source} score=${result.score}/${result.total}`);
      return res.status(200).json({ success: true, ...result });
    }

    return res.status(400).json({ success: false, error: 'Unknown action' });
  } catch (err: any) {
    console.error('[public quiz] failed:', err?.message);
    return res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
  }
}
