import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '@lib/db';
import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import { requireCourseRunTrainer } from '@lib/auth/courseRunAccess';
import {
  courseIdOfRun,
  getOralGrading,
  getOralQuestionSet,
  newOralQuestionId,
  saveOralGrading,
  saveOralQuestionSet,
} from '@lib/assessment/oralQuestioning';
import { validateOralGrading, validateOralQuestions } from '@lib/assessment/oralQuestioningRule';

/**
 * Oral Questioning graded online by the assessor (user request, 2026-12-21).
 *
 *   GET  ?courseRunId=&enrolmentIds=a,b  → the course's question set, the learner and their grading
 *   PUT  { courseRunId, questions }      → save the course's question set (K/A + question)
 *   POST { courseRunId, enrolmentIds, answers, overallComment } → submit the learner's grading;
 *        the grading roster then ticks OQ for the learner.
 *
 * Only the class's assigned trainers (and staff). The learner is named by their enrolment
 * rows in this class, so a grading can never be written for someone outside it.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseIds(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(',');
  return Array.from(new Set(list.map(v => String(v).trim()).filter(v => UUID_RE.test(v)))).slice(0, 20);
}

/** The learner behind the given enrolment rows of this class (merged learners have several). */
async function classLearner(courseRunId: string, enrolmentIds: string[]) {
  if (!enrolmentIds.length) return null;
  const { rows } = await pool.query(
    `SELECT e.id, e.user_id, COALESCE(u.full_name, e.nric, 'Learner') AS name, COALESCE(u.email, e.email) AS email,
            e.enrolment_id IS NOT NULL AS is_ssg
     FROM enrollment e
     LEFT JOIN app_user u ON u.id = e.user_id
     WHERE e.course_run_id = $1 AND e.id = ANY($2::uuid[])
     ORDER BY (e.enrolment_id IS NOT NULL) DESC`,
    [courseRunId, enrolmentIds],
  );
  if (!rows.length) return null;
  const userIds = Array.from(new Set(rows.map(r => r.user_id).filter(Boolean))) as string[];
  return {
    enrolmentIds: rows.map(r => r.id as string),
    userIds,
    primaryUserId: (rows.find(r => r.user_id)?.user_id as string | undefined) ?? null,
    primaryEnrolmentId: rows[0].id as string,
    name: rows[0].name as string,
    email: (rows.find(r => r.email)?.email as string | undefined) ?? null,
  };
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  const authUser = (req as AuthedApiRequest).authUser!;
  const courseRunId = String((req.method === 'GET' ? req.query.courseRunId : req.body?.courseRunId) ?? '');
  if (!UUID_RE.test(courseRunId)) return res.status(400).json({ error: 'courseRunId is required' });
  if (!(await requireCourseRunTrainer(authUser, res, courseRunId))) return;

  const courseId = await courseIdOfRun(courseRunId);
  if (!courseId) return res.status(404).json({ error: 'Class not found' });

  try {
    if (req.method === 'GET') {
      const set = await getOralQuestionSet(courseId);
      const enrolmentIds = parseIds(req.query.enrolmentIds);
      const learner = await classLearner(courseRunId, enrolmentIds);
      const grading = learner ? await getOralGrading(courseRunId, learner.userIds, learner.enrolmentIds) : null;
      return res.status(200).json({
        questions: set.questions,
        questionsUpdatedAt: set.updatedAt,
        learner: learner ? { name: learner.name, email: learner.email } : null,
        grading,
      });
    }

    if (req.method === 'PUT') {
      const checked = validateOralQuestions(req.body?.questions, newOralQuestionId);
      if (!checked.ok) return res.status(400).json({ error: checked.error });
      await saveOralQuestionSet(courseId, checked.questions, authUser.id);
      return res.status(200).json({ questions: checked.questions });
    }

    if (req.method === 'POST') {
      const learner = await classLearner(courseRunId, parseIds(req.body?.enrolmentIds));
      if (!learner) return res.status(404).json({ error: 'Learner is not in this class' });
      const { questions } = await getOralQuestionSet(courseId);
      const checked = validateOralGrading(questions, req.body?.answers, req.body?.overallComment);
      if (!checked.ok) return res.status(400).json({ error: checked.error });
      const { rows } = await pool.query(`SELECT full_name FROM app_user WHERE id = $1`, [authUser.id]);
      // Kept under the learner's account when they have one, so a second enrolment row
      // (manual + SSG) finds the same grading.
      const existing = await getOralGrading(courseRunId, learner.userIds, learner.enrolmentIds);
      const grading = await saveOralGrading({
        courseRunId,
        learnerUserId: existing ? existing.learnerUserId : learner.primaryUserId,
        enrolmentId: existing?.enrolmentId ?? learner.primaryEnrolmentId,
        learnerName: learner.name,
        assessorUserId: authUser.id,
        assessorName: rows[0]?.full_name ?? null,
        questions,
        answers: checked.answers,
        overallComment: checked.overallComment,
        result: checked.result,
      });
      return res.status(200).json({ grading });
    }

    res.setHeader('Allow', 'GET, PUT, POST');
    return res.status(405).json({ error: 'Method Not Allowed' });
  } catch (err: any) {
    console.error('oral-questioning failed:', err?.message);
    return res.status(500).json({ error: 'Could not save the Oral Questioning form. Please try again.' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer'] });
