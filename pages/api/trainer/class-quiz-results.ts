import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import { requireCourseRunTrainer } from '@lib/auth/courseRunAccess';
import { classMemberSql } from '@lib/enrolment/classMembership';
import { ensureClassMembershipTables } from '@lib/enrolment/classMembershipTables';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { UUID_RE, removedQuizColumns } from '../../../lib/quiz/quizRules';
import { ensureQuizAttemptClassColumn } from '../../../lib/quiz/quizAttemptClass';

export interface QuizCell {
  bestScore: number;
  bestTotal: number;
  lastScore: number;
  lastTotal: number;
  attempts: number;
  lastAt: string;
}

/**
 * GET ?courseRunUuid= → the quiz scores of one class for the class page's Quiz Results
 * section: every learner in the class (classMemberSql) × every quiz on the course (in
 * Lesson order), with the best score, last score, number of attempts and the time of the
 * last attempt. Only attempts taken in this class count. A quiz removed from the course keeps
 * its column while this class has attempts on it (`removed: true`). Same access as Course Feedback:
 * staff, or a trainer assigned to the class.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const runUuid = String(req.query.courseRunUuid || '').trim();
  if (!UUID_RE.test(runUuid)) return res.status(400).json({ success: false, error: 'courseRunUuid is required' });
  const user = (req as AuthedApiRequest).authUser!;

  try {
    if (!(await requireCourseRunTrainer(user, res, runUuid))) return;

    const run = (await pool.query(
      `SELECT cr.course_run_id, c.id AS course_id, c.title, c.resource_links
         FROM course_run cr JOIN course c ON c.id = cr.course_id
        WHERE cr.id = $1`,
      [runUuid]
    )).rows[0];
    if (!run) return res.status(404).json({ success: false, error: 'Class not found' });

    // Quizzes in Lesson order (learning unit, then subtopic); ones on a removed subtopic last.
    const order = new Map<string, { pos: number; topic: string }>();
    const subs = (await pool.query(
      `SELECT s.id::text AS id, lu.title AS topic
         FROM learning_unit lu JOIN subtopic s ON s.learning_unit_id = lu.id
        WHERE lu.course_id = $1
        ORDER BY lu.position, s.position`,
      [run.course_id]
    )).rows;
    subs.forEach((s: { id: string; topic: string }, i: number) => order.set(s.id, { pos: i, topic: s.topic || '' }));
    const links: any[] = Array.isArray(run.resource_links) ? run.resource_links : [];
    const quizzes = links
      .map((rl, i) => ({ rl, i }))
      .filter(({ rl }) => rl?.type === 'quiz' && rl?.id)
      .sort((a, b) => (order.get(a.rl.topicId)?.pos ?? 1e9) - (order.get(b.rl.topicId)?.pos ?? 1e9) || a.i - b.i)
      .map(({ rl }) => ({
        id: String(rl.id),
        title: String(rl.title || 'Quiz'),
        topic: order.get(rl.topicId)?.topic || '',
        questionCount: Array.isArray(rl.questions) ? rl.questions.length : 0,
        removed: false,
      }));

    await ensureClassMembershipTables();
    await ensureQuizAttemptClassColumn();
    const [learnerRows, attemptRows] = await Promise.all([
      pool.query(
        `SELECT DISTINCT ON (e.user_id) e.user_id::text AS user_id,
                COALESCE(NULLIF(TRIM(u.full_name), ''), e.nric, 'Unknown') AS name
           FROM enrollment e
           LEFT JOIN app_user u ON u.id = e.user_id
          WHERE e.course_run_id = $1 AND e.user_id IS NOT NULL
            AND ${classMemberSql('e')}
          ORDER BY e.user_id`,
        [runUuid]
      ),
      pool.query(
        `SELECT user_id::text AS user_id, quiz_id,
                COUNT(*)::int AS attempts,
                (array_agg(score ORDER BY score::float / NULLIF(total, 0) DESC NULLS LAST, completed_at DESC))[1] AS best_score,
                (array_agg(total ORDER BY score::float / NULLIF(total, 0) DESC NULLS LAST, completed_at DESC))[1] AS best_total,
                (array_agg(score ORDER BY completed_at DESC))[1] AS last_score,
                (array_agg(total ORDER BY completed_at DESC))[1] AS last_total,
                MAX(completed_at) AS last_at
           FROM quiz_attempt
          WHERE course_run_id = $1
          GROUP BY user_id, quiz_id`,
        [runUuid]
      ),
    ]);

    // A quiz score is never lost (user rule, 2026-12-10): attempts on a quiz that is no longer on the
    // course (removed from the Lesson, or re-pushed under a new id) still show, after the current quizzes.
    const removedQuizzes = removedQuizColumns(quizzes.map(q => q.id), attemptRows.rows);
    quizzes.push(...removedQuizzes);

    const byLearner = new Map<string, Record<string, QuizCell>>();
    for (const a of attemptRows.rows) {
      const cells = byLearner.get(a.user_id) || {};
      cells[a.quiz_id] = {
        bestScore: a.best_score,
        bestTotal: a.best_total,
        lastScore: a.last_score,
        lastTotal: a.last_total,
        attempts: a.attempts,
        lastAt: a.last_at,
      };
      byLearner.set(a.user_id, cells);
    }
    const learners = learnerRows.rows
      .map((l: { user_id: string; name: string }) => ({ userId: l.user_id, name: l.name, results: byLearner.get(l.user_id) || {} }))
      .sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name));

    return res.status(200).json({
      success: true,
      data: { classId: String(run.course_run_id || '').trim(), title: run.title, quizzes, learners },
    });
  } catch (err: any) {
    console.error('[class-quiz-results] failed:', err?.message);
    return res.status(500).json({ success: false, error: 'Could not load the quiz results' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer'] });
