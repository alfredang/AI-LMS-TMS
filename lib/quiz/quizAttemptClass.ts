import pool from '../db';
import { classMemberSql } from '../enrolment/classMembership';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';

/**
 * quiz_attempt.course_run_id: the class (course_run.id) an attempt was taken in, so a
 * score shows on that class's page. Added on first use, like the other lazily added
 * columns (migration: database/migrations/add_quiz_attempt_course_run_id.sql). Older
 * rows keep NULL.
 */
let ensured: Promise<void> | null = null;
export function ensureQuizAttemptClassColumn(): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      const { rows } = await pool.query(
        `SELECT
           EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'quiz_attempt'
                      AND column_name = 'course_run_id') AS has_column,
           EXISTS (SELECT 1 FROM pg_indexes
                    WHERE schemaname = 'public' AND indexname = 'idx_quiz_attempt_run_quiz') AS has_index`
      );
      if (rows[0]?.has_column && rows[0]?.has_index) return;
      await pool.query(`ALTER TABLE public.quiz_attempt ADD COLUMN IF NOT EXISTS course_run_id uuid`);
      await pool.query(
        `CREATE INDEX IF NOT EXISTS idx_quiz_attempt_run_quiz ON public.quiz_attempt (course_run_id, quiz_id)`
      );
    })().catch((err) => {
      ensured = null;
      throw err;
    });
  }
  return ensured;
}

/** Is the learner a current member of this class of this course? (lib/enrolment/classMembership) */
export async function isQuizClassMember(userId: string, courseId: string, courseRunId: string): Promise<boolean> {
  await ensureClassMembershipTables();
  const r = await pool.query(
    `SELECT 1
       FROM enrollment e
       JOIN course_run cr ON cr.id = e.course_run_id
      WHERE e.course_run_id = $1 AND e.user_id = $2 AND cr.course_id = $3
        AND ${classMemberSql('e')}
      LIMIT 1`,
    [courseRunId, userId, courseId]
  );
  return (r.rowCount ?? r.rows.length) > 0;
}

/**
 * The class an attempt belongs to when the client did not say (older clients, the
 * mobile app): the learner's class of this course running today, else the latest one
 * they are a member of. Null when they are in none.
 */
export async function inferQuizClass(userId: string, courseId: string): Promise<string | null> {
  await ensureClassMembershipTables();
  const r = await pool.query(
    `SELECT e.course_run_id::text AS id
       FROM enrollment e
       JOIN course_run cr ON cr.id = e.course_run_id
      WHERE e.user_id = $1 AND cr.course_id = $2
        AND ${classMemberSql('e')}
      ORDER BY (CURRENT_DATE BETWEEN COALESCE(cr.start_date, CURRENT_DATE)
                                 AND COALESCE(cr.end_date, cr.start_date, CURRENT_DATE)) DESC,
               cr.start_date DESC NULLS LAST
      LIMIT 1`,
    [userId, courseId]
  );
  return r.rows[0]?.id || null;
}
