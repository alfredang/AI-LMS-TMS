import { randomUUID } from 'node:crypto';
import pool from '@lib/db';
import {
  OralAnswer,
  OralQuestion,
  sortOralQuestions,
} from './oralQuestioningRule';

/**
 * Oral Questioning graded online (user request, 2026-12-21): the course's question
 * set and each learner's grading. Rule: lib/assessment/oralQuestioningRule.ts.
 * Tables are created on first use (twin: database/migrations/oral_questioning.sql).
 *
 * A grading keeps a copy of the questions it was given against, so a later edit of
 * the course's set never changes what a learner was assessed on.
 */

let tablesReady: Promise<void> | null = null;
export function ensureOralQuestioningTables(): Promise<void> {
  if (!tablesReady) {
    tablesReady = pool.query(`
      CREATE TABLE IF NOT EXISTS oral_question_set (
        course_id   uuid PRIMARY KEY REFERENCES course(id) ON DELETE CASCADE,
        questions   jsonb NOT NULL DEFAULT '[]'::jsonb,
        updated_by  uuid,
        updated_at  timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS oral_question_assessment (
        id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        course_run_id    uuid NOT NULL REFERENCES course_run(id) ON DELETE CASCADE,
        learner_user_id  uuid REFERENCES app_user(id) ON DELETE CASCADE,
        enrolment_id     uuid,
        learner_name     text,
        assessor_user_id uuid,
        assessor_name    text,
        questions        jsonb NOT NULL DEFAULT '[]'::jsonb,
        answers          jsonb NOT NULL DEFAULT '[]'::jsonb,
        overall_comment  text,
        result           text NOT NULL,
        submitted_at     timestamptz NOT NULL DEFAULT now(),
        updated_at       timestamptz NOT NULL DEFAULT now(),
        CHECK (learner_user_id IS NOT NULL OR enrolment_id IS NOT NULL)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS oral_question_assessment_learner_uq
        ON oral_question_assessment (course_run_id, COALESCE(learner_user_id::text, 'enrolment:' || enrolment_id::text));
    `).then(() => undefined).catch(err => { tablesReady = null; throw err; });
  }
  return tablesReady;
}

export const newOralQuestionId = () => randomUUID().replace(/-/g, '').slice(0, 12);

export async function courseIdOfRun(courseRunId: string): Promise<string | null> {
  const { rows } = await pool.query(`SELECT course_id FROM course_run WHERE id = $1`, [courseRunId]);
  return rows[0]?.course_id ?? null;
}

export async function getOralQuestionSet(courseId: string): Promise<{ questions: OralQuestion[]; updatedAt: string | null }> {
  await ensureOralQuestioningTables();
  const { rows } = await pool.query(`SELECT questions, updated_at FROM oral_question_set WHERE course_id = $1`, [courseId]);
  const questions = Array.isArray(rows[0]?.questions) ? (rows[0].questions as OralQuestion[]) : [];
  return { questions: sortOralQuestions(questions), updatedAt: rows[0]?.updated_at ? new Date(rows[0].updated_at).toISOString() : null };
}

export async function saveOralQuestionSet(courseId: string, questions: OralQuestion[], userId: string): Promise<void> {
  await ensureOralQuestioningTables();
  await pool.query(
    `INSERT INTO oral_question_set (course_id, questions, updated_by, updated_at)
     VALUES ($1, $2::jsonb, $3, now())
     ON CONFLICT (course_id) DO UPDATE SET questions = EXCLUDED.questions, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [courseId, JSON.stringify(questions), userId],
  );
}

export interface OralGrading {
  id: string;
  learnerUserId: string | null;
  enrolmentId: string | null;
  learnerName: string | null;
  assessorName: string | null;
  questions: OralQuestion[];
  answers: OralAnswer[];
  overallComment: string;
  result: string;
  submittedAt: string;
  updatedAt: string;
}

const toGrading = (r: any): OralGrading => ({
  id: r.id,
  learnerUserId: r.learner_user_id,
  enrolmentId: r.enrolment_id,
  learnerName: r.learner_name,
  assessorName: r.assessor_name,
  questions: Array.isArray(r.questions) ? r.questions : [],
  answers: Array.isArray(r.answers) ? r.answers : [],
  overallComment: r.overall_comment || '',
  result: r.result,
  submittedAt: new Date(r.submitted_at).toISOString(),
  updatedAt: new Date(r.updated_at).toISOString(),
});

/** The learner's grading in the class, looked up by any of their accounts or enrolment rows. */
export async function getOralGrading(courseRunId: string, userIds: string[], enrolmentIds: string[]): Promise<OralGrading | null> {
  await ensureOralQuestioningTables();
  const { rows } = await pool.query(
    `SELECT * FROM oral_question_assessment
     WHERE course_run_id = $1
       AND (learner_user_id = ANY($2::uuid[]) OR enrolment_id = ANY($3::uuid[]))
     ORDER BY updated_at DESC LIMIT 1`,
    [courseRunId, userIds, enrolmentIds],
  );
  return rows[0] ? toGrading(rows[0]) : null;
}

export async function saveOralGrading(input: {
  courseRunId: string;
  learnerUserId: string | null;
  enrolmentId: string | null;
  learnerName: string | null;
  assessorUserId: string;
  assessorName: string | null;
  questions: OralQuestion[];
  answers: OralAnswer[];
  overallComment: string;
  result: string;
}): Promise<OralGrading> {
  await ensureOralQuestioningTables();
  const { rows } = await pool.query(
    `INSERT INTO oral_question_assessment
       (course_run_id, learner_user_id, enrolment_id, learner_name, assessor_user_id, assessor_name,
        questions, answers, overall_comment, result)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10)
     ON CONFLICT (course_run_id, COALESCE(learner_user_id::text, 'enrolment:' || enrolment_id::text))
     DO UPDATE SET enrolment_id = COALESCE(EXCLUDED.enrolment_id, oral_question_assessment.enrolment_id),
                   learner_name = EXCLUDED.learner_name,
                   assessor_user_id = EXCLUDED.assessor_user_id,
                   assessor_name = EXCLUDED.assessor_name,
                   questions = EXCLUDED.questions,
                   answers = EXCLUDED.answers,
                   overall_comment = EXCLUDED.overall_comment,
                   result = EXCLUDED.result,
                   updated_at = now()
     RETURNING *`,
    [
      input.courseRunId, input.learnerUserId, input.enrolmentId, input.learnerName,
      input.assessorUserId, input.assessorName,
      JSON.stringify(input.questions), JSON.stringify(input.answers), input.overallComment || null, input.result,
    ],
  );
  return toGrading(rows[0]);
}

/** Learners of the class with a submitted Oral Questioning grading: account ids and enrolment ids. */
export async function oralGradedKeys(courseRunId: string): Promise<{ userIds: Set<string>; enrolmentIds: Set<string> }> {
  await ensureOralQuestioningTables();
  const { rows } = await pool.query(
    `SELECT learner_user_id, enrolment_id FROM oral_question_assessment WHERE course_run_id = $1`,
    [courseRunId],
  );
  return {
    userIds: new Set(rows.map(r => r.learner_user_id).filter(Boolean)),
    enrolmentIds: new Set(rows.map(r => r.enrolment_id).filter(Boolean)),
  };
}
