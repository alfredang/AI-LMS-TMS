import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { isStaff } from '../../../lib/auth/courseRunAccess';
import { listUnassignedUpcomingRuns } from '../../../lib/trainers/courseDefaultTrainer';
import { courseBackupTrainers, ensureCourseLastTrainerSchema, setCourseLastTrainer, setTenantLastTrainer, tenantLastTrainer } from '../../../lib/trainers/courseLastTrainer';
import { inviteTrainerForClassNow } from '../../../lib/trainers/trainerInvitationTrigger';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Course editor → Approved Trainers → Last: the default last trainer (user rules,
 * 2026-12-20 and 2026-12-25). The last stage of the invitations, after the unstarred trainers
 * (lib/trainers/invitationStageRule.ts): accepts or declines like any other, reminded every
 * 3 days until they answer or the day before the class starts, then staff are alerted to source a trainer. Staff only.
 *
 * A course's own last trainer (`course.last_trainer_id`) wins over the one set for all courses
 * (`training_provider.default_last_trainer_id`, Templates → Trainer Invitation Email).
 *
 * GET  ?courseId=     → { trainer, allCourses, none, own }: the course's effective one, the one for all
 *                       courses, whether the course has none, and whether it is the course's own
 * GET  ?allCourses=1  → { trainer }
 * POST { allCourses: true, trainerId|trainerEmail|null } → save for all courses; sends no invitation
 * POST { courseId, none: true } → the course has no default last trainer; sends no invitation
 * POST { courseId, trainerId|trainerEmail|null, applyToUpcoming } → save; optionally run the
 *      invitation step for every upcoming class with learners and no trainer, which reaches the last
 *      trainer only where the default, starred and unstarred trainers were already invited → { applied[], invited }.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  const user = (req as AuthedApiRequest).authUser!;
  if (!isStaff(user)) return res.status(403).json({ success: false, error: 'Forbidden' });
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });

  try {
    await ensureCourseLastTrainerSchema();
    const courseId = String((req.method === 'GET' ? req.query.courseId : req.body?.courseId) || '').trim();
    const flag = req.method === 'GET' ? req.query.allCourses : req.body?.allCourses;
    const allCourses = flag === true || flag === 'true' || flag === '1';
    if (allCourses && req.method === 'GET') return res.status(200).json({ success: true, trainer: await tenantLastTrainer() });
    if (!allCourses && !UUID_RE.test(courseId)) return res.status(400).json({ success: false, error: 'courseId is required' });
    if (req.method === 'GET') {
      const { last, none, own } = await courseBackupTrainers(courseId);
      return res.status(200).json({ success: true, trainer: last, allCourses: await tenantLastTrainer(), none: !!none, own: !!own });
    }

    let trainerId: string | null = req.body?.trainerId ? String(req.body.trainerId).trim() : null;
    if (trainerId && !UUID_RE.test(trainerId)) return res.status(400).json({ success: false, error: 'trainerId must be a user id' });
    // The approved-trainers table knows trainers by email, not id.
    const rawEmail = typeof req.body?.trainerEmail === 'string' ? req.body.trainerEmail.trim().toLowerCase() : '';
    if (!trainerId && rawEmail) {
      const byEmail = await pool.query(`SELECT id FROM app_user WHERE LOWER(email) = $1 LIMIT 1`, [rawEmail]);
      if (byEmail.rowCount === 0) return res.status(400).json({ success: false, error: `No LMS account for ${rawEmail}` });
      trainerId = byEmail.rows[0].id;
    }

    let trainer;
    try {
      trainer = allCourses ? await setTenantLastTrainer(trainerId) : await setCourseLastTrainer(courseId, trainerId, req.body?.none === true);
    } catch (e) {
      const message = e instanceof Error ? e.message : '';
      if (/not a trainer|Course not found/.test(message)) return res.status(400).json({ success: false, error: message });
      throw e;
    }
    if (allCourses) {
      console.log(`[course last-trainer] ${user.id} set the default last trainer of all courses → ${trainer?.id ?? 'none'}`);
      return res.status(200).json({ success: true, trainer, allCourses: true });
    }
    console.log(`[course last-trainer] ${user.id} set course ${courseId} default last trainer → ${trainer?.email ?? 'none'}`);

    // Classes with learners and no trainer: the invitation step runs for each. It invites the
    // first approved trainer not yet invited, so the last trainer is reached only where everyone
    // before them was invited; a class with an invitation already out keeps it.
    const applied: { course_run_id: string; start_date: string; status: string; error?: string }[] = [];
    if (trainer && (req.body?.applyToUpcoming === true || req.body?.applyToUpcoming === 'true')) {
      for (const run of await listUnassignedUpcomingRuns(courseId)) {
        try {
          const r = await inviteTrainerForClassNow(run.id, 'default last trainer set');
          applied.push({ course_run_id: run.course_run_id, start_date: run.start_date, status: r.status || (r.decision.invite ? 'sent' : r.decision.reason) });
        } catch (e: any) {
          applied.push({ course_run_id: run.course_run_id, start_date: run.start_date, status: 'error', error: e?.message || 'failed' });
        }
      }
    }
    const now = await courseBackupTrainers(courseId);
    return res.status(200).json({ success: true, trainer: now.last, none: !!now.none, own: !!now.own, applied, invited: applied.filter((a) => a.status === 'sent').length });
  } catch (err: any) {
    console.error('[course last-trainer] failed:', err?.message);
    return res.status(500).json({ success: false, error: err?.message || 'Internal server error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
