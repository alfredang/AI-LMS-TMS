import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { isStaff } from '../../../lib/auth/courseRunAccess';
import { ensureCourseDefaultTrainerSchema, listTrainerOptions, listUnassignedUpcomingRuns, putDefaultTrainerFirst } from '../../../lib/trainers/courseDefaultTrainer';
import { inviteTrainerForClassNow } from '../../../lib/trainers/trainerInvitationTrigger';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Course editor → Approved Trainers → Default, and Assign Trainer → ★ (`course.default_trainer_id`).
 * The default trainer is rank 1 of the course's approved trainers (the star of the stars): the
 * first trainer invited to every class of the course, to accept or decline like any other; no
 * answer, and the trainer is reminded after 3 days and the next trainer invited after 7 (user rule, 2026-12-17;
 * database/migrations/default_trainer_is_invited.sql). Nobody is assigned without asking. Staff only.
 *
 * GET  ?courseId=                                  → { trainer, trainers[], unassignedUpcoming }
 * POST { courseId, trainerId|trainerEmail|null, applyToUpcoming } → save; optionally invite the trainer
 *      to every upcoming run with learners and no trainer yet → { applied[], invited }.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  const user = (req as AuthedApiRequest).authUser!;
  if (!isStaff(user)) return res.status(403).json({ success: false, error: 'Forbidden' });

  try {
    await ensureCourseDefaultTrainerSchema();
    const courseId = String((req.method === 'GET' ? req.query.courseId : req.body?.courseId) || '').trim();
    if (!UUID_RE.test(courseId)) return res.status(400).json({ success: false, error: 'courseId is required' });

    const found = await pool.query(
      `SELECT c.default_trainer_id, u.full_name, u.email
         FROM course c LEFT JOIN app_user u ON u.id = c.default_trainer_id
        WHERE c.id = $1`, [courseId]
    );
    if (found.rowCount === 0) return res.status(404).json({ success: false, error: 'Course not found' });
    const row = found.rows[0];
    const current = row.default_trainer_id ? { id: row.default_trainer_id, name: row.full_name, email: row.email } : null;

    if (req.method === 'GET') {
      const [trainers, unassigned] = await Promise.all([listTrainerOptions(), listUnassignedUpcomingRuns(courseId)]);
      return res.status(200).json({ success: true, trainer: current, trainers, unassignedUpcoming: unassigned.length });
    }

    if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });

    const rawId = req.body?.trainerId;
    let trainerId: string | null = rawId ? String(rawId).trim() : null;
    if (trainerId && !UUID_RE.test(trainerId)) return res.status(400).json({ success: false, error: 'trainerId must be a user id' });
    // The approved-trainers table knows trainers by email, not id.
    const rawEmail = typeof req.body?.trainerEmail === 'string' ? req.body.trainerEmail.trim().toLowerCase() : '';
    if (!trainerId && rawEmail) {
      const byEmail = await pool.query(`SELECT id FROM app_user WHERE LOWER(email) = $1 LIMIT 1`, [rawEmail]);
      if (byEmail.rowCount === 0) return res.status(400).json({ success: false, error: `No LMS account for ${rawEmail}` });
      trainerId = byEmail.rows[0].id;
    }

    let trainer: { id: string; name: string; email: string } | null = null;
    if (trainerId) {
      const t = await pool.query(
        `SELECT u.id, u.full_name AS name, u.email FROM app_user u
          WHERE u.id = $1 AND EXISTS (SELECT 1 FROM user_role_map m WHERE m.user_id = u.id AND m.role = 'Trainer')`,
        [trainerId]
      );
      if (t.rowCount === 0) return res.status(400).json({ success: false, error: 'That user is not a trainer' });
      trainer = t.rows[0];
    }

    await pool.query('UPDATE course SET default_trainer_id = $1, updated_at = NOW() WHERE id = $2', [trainerId, courseId]);
    // The default trainer is always first in the approved trainer list.
    if (trainerId) await putDefaultTrainerFirst(courseId);
    console.log(`[course default-trainer] ${user.id} set course ${courseId} default trainer → ${trainer?.email ?? 'none'}`);

    // The upcoming classes with learners and no trainer: the default trainer is invited to each
    // (rank 1 of the approved trainers), to accept or decline; nobody is assigned without asking
    // (user rule, 2026-12-17). A class with an invitation already out keeps it.
    const applied: { course_run_id: string; start_date: string; status: string; error?: string }[] = [];
    if (trainer && (req.body?.applyToUpcoming === true || req.body?.applyToUpcoming === 'true')) {
      const runs = await listUnassignedUpcomingRuns(courseId);
      for (const run of runs) {
        try {
          const r = await inviteTrainerForClassNow(run.id, 'default trainer set');
          applied.push({ course_run_id: run.course_run_id, start_date: run.start_date, status: r.status || (r.decision.invite ? 'sent' : r.decision.reason) });
        } catch (e: any) {
          applied.push({ course_run_id: run.course_run_id, start_date: run.start_date, status: 'error', error: e?.message || 'failed' });
        }
      }
    }
    const invited = applied.filter((a) => a.status === 'sent').length;

    return res.status(200).json({ success: true, trainer, applied, invited });
  } catch (err: any) {
    console.error('[course default-trainer] failed:', err?.message);
    return res.status(500).json({ success: false, error: err?.message || 'Internal server error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
