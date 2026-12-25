import pool from '../db';
import { runHasLearnersSql } from '../class/confirmedClassRule';
import { NOBODY_LEFT_TO_INVITE, sendExhaustedListAlert, sendNextTrainerInvitationForCourseRun } from '../trainerInvitationSender';
import { ensureCourseDefaultTrainerSchema } from './courseDefaultTrainer';
import { inviteDecision, pendingInvitationSql, resolveClassHasTrainerSql, TRAINER_INVITATION_TASK_ID, type InviteDecision } from './trainerInvitationTriggerRule';

/**
 * The EVENT trigger of the Trainer Assignment Agentic Flow (user rule, 2026-12-17): "once a new class
 * is created, or a new learner is added to an existing class with no confirmed trainer", invite the
 * next stage of approved trainers now (rules: ./trainerInvitationTriggerRule.ts for when,
 * ./invitationStageRule.ts for who). The SCHEDULE trigger is the
 * Monday sweep, pages/api/external/auto-send-trainer-invitations.ts.
 *
 * Every path that puts a learner in a class calls inviteTrainerForClassSoon: a Direct Application,
 * a website order or SWDA form (enrolLearner), a company application, Assign Student, bulk
 * enrolment, an SSG enrolment made on TMS or found on TPGateway, a learner moved to another class.
 * A new class gets its invitation with its first learner (no learners, no trainer), and the first
 * invitation goes to the course's default trainer, who accepts or declines like every trainer. Runs only while
 * the Auto Send Trainer Invitations job is switched on (tenant opt-in), and sends the Training team
 * alert (E1, once per round) when nobody is left to invite: every approved trainer already invited,
 * none who could be invited (no Trainer account, a class at the same time), or no approved trainer.
 * A decline and a "Class at the Same Time" refusal (pages/api/public/trainer-invitation/respond.ts)
 * and expired invitations (./expireTrainerInvitations.ts) go on through here, so they pass the same
 * checks: while another trainer of the stage has yet to answer, nothing is sent.
 *
 * `runRef` is the course_run UUID or the SSG course run ID.
 */
export async function inviteTrainerForClassNow(runRef: string, why: string): Promise<{ decision: InviteDecision; status?: string; alert?: string }> {
  const job = (await pool.query(`SELECT enabled, days_in_advance FROM scheduler_config WHERE id = $1`, [TRAINER_INVITATION_TASK_ID]).catch(() => ({ rows: [] as any[] })))
    .rows[0];
  if (job?.enabled !== true) return { decision: { invite: false, reason: 'paused' }, status: 'job_off' };
  // The default trainer is invited, never assigned without asking: make sure the database agrees.
  await ensureCourseDefaultTrainerSchema().catch((e) => console.warn('[trainerInvitationTrigger] default-trainer schema:', e instanceof Error ? e.message : e));
  // A trainer on the TMS or TPGateway, the database's Confirmed definition (classHasTrainerSql).
  const hasTrainerSql = await resolveClassHasTrainerSql(pool, 'cr');
  const row = (await pool.query(
    `SELECT cr.course_run_id,
            (COALESCE(cr.is_deleted, false) OR cr.class_status = 'Cancelled') AS cancelled,
            (cr.end_date IS NOT NULL AND cr.end_date < (NOW() AT TIME ZONE 'Asia/Singapore')::date) AS ended,
            (cr.start_date::date - (NOW() AT TIME ZONE 'Asia/Singapore')::date)::int AS days_to_start,
            ${runHasLearnersSql('cr')} AS has_learners,
            ${hasTrainerSql} AS has_trainer,
            ${pendingInvitationSql('cr')} AS pending,
            COALESCE(cr.invitation_paused, false) AS paused, cr.id::text AS uuid
       FROM course_run cr WHERE cr.id::text = $1 OR cr.course_run_id = $1
      ORDER BY (cr.id::text = $1) DESC, COALESCE(cr.is_deleted, false) LIMIT 1`, [runRef])).rows[0];
  if (!row) return { decision: { invite: false, reason: 'cancelled' }, status: 'class_not_found' };
  const decision = inviteDecision({
    courseRunId: row.course_run_id, cancelledOrDeleted: row.cancelled, ended: row.ended, hasLearners: row.has_learners,
    hasTrainer: row.has_trainer, pendingInvitation: row.pending, invitationsPaused: row.paused,
    daysToStart: row.days_to_start, windowDays: Number(job.days_in_advance) || null,
  });
  if (!decision.invite) return { decision };
  const runUuid: string = row.uuid;
  const result = await sendNextTrainerInvitationForCourseRun({ courseRunUuid: runUuid });
  console.log(`[trainerInvitationTrigger] ${why}: run=${row.course_run_id} ${result.status}${result.trainerName ? ` (${result.trainerName})` : ''}`);
  if (!NOBODY_LEFT_TO_INVITE.has(result.status)) return { decision, status: result.status };
  const alert = await sendExhaustedListAlert(runUuid);
  return { decision, status: result.status, alert: alert.status };
}

/** Wait before checking, so the learner's row is committed and a bulk enrolment makes one call. */
export const INVITE_TRIGGER_DELAY_MS = 3000;

/**
 * Classes with a trigger waiting or running, shared by every API bundle of this process. A call that
 * comes while the class is being invited runs once more afterwards: the last trainer of a stage may
 * decline at that very moment.
 */
const queued: Map<string, 'waiting' | 'running' | 'again'> = ((globalThis as any).__trainerInviteTriggerState ??= new Map());

/**
 * Fire-and-forget form of inviteTrainerForClassNow, for the enrolment paths. One call per class at a
 * time: twenty learners added at once give one invitation, never twenty.
 */
export function inviteTrainerForClassSoon(runRef: string | null | undefined, why: string): void {
  const key = String(runRef ?? '').trim();
  if (!key) return;
  if (queued.has(key)) {
    if (queued.get(key) === 'running') queued.set(key, 'again');
    return;
  }
  queued.set(key, 'waiting');
  setTimeout(() => {
    queued.set(key, 'running');
    inviteTrainerForClassNow(key, why)
      .catch((e) => console.warn('[trainerInvitationTrigger] failed:', e instanceof Error ? e.message : e))
      .finally(() => {
        const again = queued.get(key) === 'again';
        queued.delete(key);
        if (again) inviteTrainerForClassSoon(key, why);
      });
  }, INVITE_TRIGGER_DELAY_MS);
}
