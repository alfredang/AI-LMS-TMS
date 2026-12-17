import pool from '../db';
import { runHasLearnersSql } from '../class/confirmedClassRule';
import { sendExhaustedListAlert, sendNextTrainerInvitationForCourseRun } from '../trainerInvitationSender';
import { inviteDecision, pendingInvitationSql, TRAINER_INVITATION_TASK_ID, type InviteDecision } from './trainerInvitationTriggerRule';

/**
 * Invite the next approved trainer for one class now, when the class needs one
 * (rule: ./trainerInvitationTriggerRule.ts). Called when a Direct Application or a website order
 * puts a learner in a class. Runs only while the Auto Send Trainer Invitations job is switched on
 * (tenant opt-in), never throws, and sends the Training team alert when every approved trainer
 * was already invited.
 */
export async function inviteTrainerForClassNow(runUuid: string, why: string): Promise<{ decision: InviteDecision; status?: string; alert?: string }> {
  const on = (await pool.query(`SELECT enabled FROM scheduler_config WHERE id = $1`, [TRAINER_INVITATION_TASK_ID]).catch(() => ({ rows: [] as any[] })))
    .rows[0]?.enabled === true;
  if (!on) return { decision: { invite: false, reason: 'paused' }, status: 'job_off' };
  const row = (await pool.query(
    `SELECT cr.course_run_id,
            (COALESCE(cr.is_deleted, false) OR cr.class_status = 'Cancelled') AS cancelled,
            (cr.end_date IS NOT NULL AND cr.end_date < (NOW() AT TIME ZONE 'Asia/Singapore')::date) AS ended,
            ${runHasLearnersSql('cr')} AS has_learners,
            EXISTS (SELECT 1 FROM course_run_trainer crt WHERE crt.course_run_id = cr.id) AS has_trainer,
            ${pendingInvitationSql('cr')} AS pending,
            COALESCE(cr.invitation_paused, false) AS paused
       FROM course_run cr WHERE cr.id = $1`, [runUuid])).rows[0];
  if (!row) return { decision: { invite: false, reason: 'cancelled' }, status: 'class_not_found' };
  const decision = inviteDecision({
    courseRunId: row.course_run_id, cancelledOrDeleted: row.cancelled, ended: row.ended, hasLearners: row.has_learners,
    hasTrainer: row.has_trainer, pendingInvitation: row.pending, invitationsPaused: row.paused,
  });
  if (!decision.invite) return { decision };
  const result = await sendNextTrainerInvitationForCourseRun({ courseRunUuid: runUuid });
  console.log(`[trainerInvitationTrigger] ${why}: run=${row.course_run_id} ${result.status}${result.trainerName ? ` (${result.trainerName})` : ''}`);
  if (result.status !== 'skipped_all_invited') return { decision, status: result.status };
  const alert = await sendExhaustedListAlert(runUuid);
  return { decision, status: result.status, alert: alert.status };
}

/** Fire-and-forget form of inviteTrainerForClassNow, for the enrolment paths. */
export function inviteTrainerForClassSoon(runUuid: string | null | undefined, why: string): void {
  if (!runUuid) return;
  setImmediate(() => {
    inviteTrainerForClassNow(runUuid, why).catch((e) => console.warn('[trainerInvitationTrigger] failed:', e instanceof Error ? e.message : e));
  });
}
