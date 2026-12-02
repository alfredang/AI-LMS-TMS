import { createHash, randomBytes } from 'crypto';
import pool from '../db';
import { classMemberSql } from '../enrolment/classMembership';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { findQuiz, markQuiz, toLearnerQuestion, UUID_RE, type LearnerQuizQuestion, type QuizQuestionDef } from './quizRules';
import { ensureQuizAttemptClassColumn, inferQuizClass, isQuizClassMember } from './quizAttemptClass';

/**
 * Quiz access without a sign-in, so every score lands on the learner's own account.
 *
 * A quiz (a Quiz asset on a subtopic, stored in course.resource_links) is reached two ways:
 *   1. Personal QR — the learner opens the quiz on their class page and scans their OWN
 *      QR code. The link carries a ticket issued to the signed-in learner, so the phone
 *      needs no sign-in and the attempt is theirs.
 *   2. Trainer's shared QR — the classroom screen shows one QR for everybody. A learner
 *      who is not signed in enters their name and email; the email must belong to a
 *      learner in a class of this course (`classMemberSql`), and the attempt is saved to
 *      that learner's account.
 *
 * Either way the browser holds a short-lived opaque ticket; only its SHA-256 hash is
 * stored (`quiz_ticket`), and it is good for one learner on one quiz.
 *
 * The score is recorded against the learner's class (quiz_attempt.course_run_id) so the
 * trainer sees it in Quiz Results on the class page: the class the QR code was shown in
 * when the learner is a member of it, else the learner's current class of the course.
 * A learner never receives the answer key: `learnerQuiz` strips it, and the marks come
 * back from `scoreAndSave` after they submit.
 */

export { UUID_RE };
export const TICKET_HOURS = 6;

export type { QuizQuestionDef };
export interface QuizDef {
  id: string;
  courseId: string;
  title: string;
  courseTitle: string;
  courseCode: string | null;
  questions: QuizQuestionDef[];
}
/** The quiz as a learner may read it before submitting: no answer key, no explanations. */
export type LearnerQuiz = Omit<QuizDef, 'questions'> & { questions: LearnerQuizQuestion[] };
export function learnerQuiz(quiz: QuizDef): LearnerQuiz {
  return { ...quiz, questions: quiz.questions.map(toLearnerQuestion) };
}

export interface QuizTicket {
  userId: string;
  courseId: string;
  quizId: string;
  source: 'personal' | 'shared';
  /** course_run.id of the class the attempt counts for; null = the learner's current class. */
  courseRunId?: string | null;
}

let ticketTableReady: Promise<void> | null = null;
export function ensureQuizTicketTable(): Promise<void> {
  if (!ticketTableReady) {
    ticketTableReady = pool.query(`
      CREATE TABLE IF NOT EXISTS quiz_ticket (
        token_hash   text PRIMARY KEY,
        user_id      uuid NOT NULL,
        course_id    uuid NOT NULL,
        quiz_id      text NOT NULL,
        source       text NOT NULL,
        entered_name text,
        created_at   timestamptz NOT NULL DEFAULT now(),
        expires_at   timestamptz NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_quiz_ticket_expires ON quiz_ticket (expires_at);
      ALTER TABLE quiz_ticket ADD COLUMN IF NOT EXISTS course_run_id uuid;
    `).then(() => undefined).catch((err) => { ticketTableReady = null; throw err; });
  }
  return ticketTableReady;
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** The quiz with its course, or null when the course or quiz does not exist. */
export async function loadQuiz(courseId: string, quizId: string): Promise<QuizDef | null> {
  if (!UUID_RE.test(courseId) || !quizId) return null;
  const r = await pool.query(`SELECT title, course_code, resource_links FROM course WHERE id = $1 LIMIT 1`, [courseId]);
  const row = r.rows[0];
  if (!row) return null;
  const quiz = findQuiz(row.resource_links, quizId);
  if (!quiz) return null;
  return {
    id: quizId,
    courseId,
    title: quiz.title || 'Quiz',
    courseTitle: row.title,
    courseCode: row.course_code,
    questions: (Array.isArray(quiz.questions) ? quiz.questions : []).map((q: any) => ({
      id: String(q.id),
      question: String(q.question || ''),
      options: Array.isArray(q.options) ? q.options.map((o: any) => String(o)) : [],
      correctIndex: Number(q.correctIndex),
      explanation: typeof q.explanation === 'string' ? q.explanation : undefined,
    })),
  };
}

/** The learner's latest attempt on the quiz; with a class, in that class only. */
export async function latestAttempt(userId: string, courseId: string, quizId: string, courseRunId?: string | null) {
  if (courseRunId) await ensureQuizAttemptClassColumn();
  const a = await pool.query(
    `SELECT score, total, completed_at FROM quiz_attempt
      WHERE user_id = $1 AND course_id = $2 AND quiz_id = $3${courseRunId ? ' AND course_run_id = $4' : ''}
      ORDER BY completed_at DESC LIMIT 1`,
    courseRunId ? [userId, courseId, quizId, courseRunId] : [userId, courseId, quizId]
  );
  return a.rows[0]
    ? { score: a.rows[0].score as number, total: a.rows[0].total as number, completedAt: a.rows[0].completed_at as string }
    : null;
}

/**
 * The class a ticket's attempt counts for: the class the QR code named when the learner
 * is a member of it, else null (the learner's current class is used at submit).
 */
export async function ticketClass(userId: string, courseId: string, requestedRunId: unknown): Promise<string | null> {
  const id = typeof requestedRunId === 'string' ? requestedRunId.trim() : '';
  if (!id || !UUID_RE.test(id)) return null;
  return (await isQuizClassMember(userId, courseId, id)) ? id : null;
}

/**
 * Marks the answers server-side and records the attempt against the learner and their
 * class (`courseRunId`, else the learner's current class of the course).
 */
export async function scoreAndSave(userId: string, quiz: QuizDef, answers: Record<string, unknown>, courseRunId?: string | null) {
  const runId = courseRunId || (await inferQuizClass(userId, quiz.courseId));
  const { score, total, breakdown } = markQuiz(quiz.questions, answers);
  await ensureQuizAttemptClassColumn();
  const ins = await pool.query(
    `INSERT INTO quiz_attempt (user_id, course_id, quiz_id, score, total, answers, course_run_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, completed_at`,
    [userId, quiz.courseId, quiz.id, score, total, JSON.stringify(answers), runId]
  );
  return { attemptId: ins.rows[0].id as string, completedAt: ins.rows[0].completed_at as string, courseRunId: runId, score, total, breakdown };
}

/** Issues a ticket for one learner on one quiz; returns the opaque token (never stored). */
export async function issueTicket(t: QuizTicket, enteredName: string | null = null): Promise<string> {
  await ensureQuizTicketTable();
  const token = randomBytes(24).toString('base64url');
  await pool.query(
    `INSERT INTO quiz_ticket (token_hash, user_id, course_id, quiz_id, source, entered_name, expires_at, course_run_id)
     VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(hours => $7), $8)`,
    [hashToken(token), t.userId, t.courseId, t.quizId, t.source, enteredName, TICKET_HOURS, t.courseRunId || null]
  );
  // Housekeeping: expired tickets are useless.
  pool.query(`DELETE FROM quiz_ticket WHERE expires_at < now() - interval '1 day'`).catch(() => {});
  return token;
}

/** The ticket behind a token, or null when unknown or expired. */
export async function readTicket(token: unknown): Promise<QuizTicket | null> {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  await ensureQuizTicketTable();
  const r = await pool.query(
    `SELECT user_id, course_id, quiz_id, source, course_run_id FROM quiz_ticket WHERE token_hash = $1 AND expires_at > now()`,
    [hashToken(token)]
  );
  const row = r.rows[0];
  return row
    ? { userId: row.user_id, courseId: row.course_id, quizId: row.quiz_id, source: row.source, courseRunId: row.course_run_id || null }
    : null;
}

/**
 * The learner account an email belongs to, among the current members of any class of
 * this course (latest class first). Matches the account's sign-in, secondary and
 * additional emails and the enrolment's own email.
 */
export async function findCourseLearnerByEmail(courseId: string, email: string): Promise<{ id: string; fullName: string } | null> {
  await ensureClassMembershipTables();
  const r = await pool.query(
    `SELECT u.id, u.full_name
       FROM enrollment e
       JOIN course_run cr ON cr.id = e.course_run_id
       JOIN app_user u ON u.id = e.user_id
      WHERE cr.course_id = $1
        AND COALESCE(cr.is_deleted, false) = false
        AND COALESCE(lower(u.account_status), 'active') = 'active'
        AND (lower(u.email) = $2 OR lower(u.secondary_email) = $2 OR lower(e.email) = $2
             OR EXISTS (SELECT 1 FROM unnest(COALESCE(u.additional_emails, '{}')) ae WHERE lower(ae) = $2))
        AND ${classMemberSql('e')}
      ORDER BY cr.start_date DESC NULLS LAST
      LIMIT 1`,
    [courseId, email]
  );
  return r.rows[0] ? { id: r.rows[0].id, fullName: r.rows[0].full_name } : null;
}

export async function userFullName(userId: string): Promise<string | null> {
  const r = await pool.query(`SELECT full_name FROM app_user WHERE id = $1`, [userId]);
  return r.rows[0]?.full_name ?? null;
}
