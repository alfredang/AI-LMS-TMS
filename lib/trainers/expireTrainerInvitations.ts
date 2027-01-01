import pool from '../db';
import { invitationExpiredSql, resolveClassHasTrainerSql, TRAINER_INVITATION_TASK_ID } from './trainerInvitationTriggerRule';
import { inviteTrainerForClassNow } from './trainerInvitationTrigger';
import { runStopRequested } from '../sop/workflowStop';
import type { ExecutionStep } from '../sop/workflowExecutionRule';
import { expiredStep, invitationSteps } from './trainerEmailLogRule';

/**
 * No answer in time: the invitation expires and the next stage of approved trainers is invited
 * at once (user rules, 2026-12-17 and 2026-12-25; rules: invitationExpired in
 * ./trainerInvitationTriggerRule.ts, ./invitationStageRule.ts). Every trainer has 7 days,
 * the default trainer included; the default last trainer has until the day before the class (user
 * rule, 2027-01-01), and then staff are alerted. Used by the daily job expire_trainer_invitations and
 * first by the Monday sweep (pages/api/external/auto-send-trainer-invitations.ts).
 *
 * Classes that meanwhile got a trainer (on the TMS or TPGateway: resolveClassHasTrainerSql, the
 * database's Confirmed definition) keep their invitation as it is.
 */
export interface ExpiredInvitation {
  trainer_name: string | null;
  trainer_email: string | null;
  /** course_run UUID */
  course_run_id: string;
  /** SSG course run ID */
  external_run_id: string | null;
}

export async function expireUnansweredInvitations(): Promise<ExpiredInvitation[]> {
  const hasTrainerSql = await resolveClassHasTrainerSql(pool, 'cr');
  const r = await pool.query(
    `UPDATE trainer_invitation ti
        SET status = 'expired', updated_at = NOW()
       FROM course_run cr
      WHERE cr.id = ti.course_run_id
        AND ti.status = 'pending'
        AND ${invitationExpiredSql('ti')}
        AND NOT ${hasTrainerSql}
      RETURNING ti.trainer_name, ti.trainer_email, ti.course_run_id::text AS course_run_id, cr.course_run_id AS external_run_id`
  );
  return r.rows;
}

/**
 * The daily job: expire unanswered invitations, then invite each class's next stage, once per class
 * however many of its invitations expired, through the event trigger's checks (job on, learners, no trainer, not paused; the Training team
 * alert when nobody is left). `dryRun` only lists what would expire.
 */
export async function runInvitationExpiry(opts: { dryRun?: boolean } = {}) {
  if (opts.dryRun) {
    const hasTrainerSql = await resolveClassHasTrainerSql(pool, 'cr');
    const due = (await pool.query(
      `SELECT ti.trainer_name, ti.trainer_email, ti.course_run_id::text AS course_run_id, cr.course_run_id AS external_run_id,
              ti.sent_at
         FROM trainer_invitation ti JOIN course_run cr ON cr.id = ti.course_run_id
        WHERE ti.status = 'pending' AND ${invitationExpiredSql('ti')}
          AND NOT ${hasTrainerSql}
        ORDER BY ti.sent_at`)).rows;
    return { dryRun: true, wouldExpire: due.length, invitations: due };
  }
  // Automatic invitations switched off: leave every invitation as it is (staff run it by hand).
  const on = (await pool.query(`SELECT enabled FROM scheduler_config WHERE id = $1`, [TRAINER_INVITATION_TASK_ID])
    .catch(() => ({ rows: [] as any[] }))).rows[0]?.enabled === true;
  if (!on) return { dryRun: false, expired: 0, results: [], skipped: 'auto_send_trainer_invitations is off' };
  const expired = await expireUnansweredInvitations();
  // The Execution tab's steps: whose invitation expired, and which trainer was emailed next, and when.
  const executionSteps: ExecutionStep[] = expired.map((row) => expiredStep(row, new Date()));
  const byClass = new Map<string, ExpiredInvitation[]>();
  for (const row of expired) byClass.set(row.course_run_id, [...(byClass.get(row.course_run_id) || []), row]);
  const results: Array<ExpiredInvitation & { next: string }> = [];
  for (const rows of byClass.values()) {
    // Stopped on the Execution tab: the Monday sweep invites the next stage of the classes left.
    if (await runStopRequested()) break;
    const row = { ...rows[0], trainer_name: rows.map((r) => r.trainer_name).join(', '), trainer_email: rows.map((r) => r.trainer_email).join(', ') };
    console.log(`⌛ [expireTrainerInvitations] no answer in time: ${row.trainer_name} on run ${row.external_run_id}; inviting the next stage`);
    try {
      const r = await inviteTrainerForClassNow(row.course_run_id, 'invitation expired without an answer');
      if (r.result) executionSteps.push(...invitationSteps(r.result, new Date()));
      results.push({ ...row, next: r.status || (r.decision.invite ? 'sent' : r.decision.reason) });
    } catch (e) {
      executionSteps.push(...invitationSteps({ status: 'error', courseRunId: row.external_run_id, message: e instanceof Error ? e.message : String(e) }, new Date()));
      results.push({ ...row, next: `error: ${e instanceof Error ? e.message : String(e)}` });
    }
  }
  if (!executionSteps.length) executionSteps.push({ name: 'No invitation expired today', status: 'completed' });
  return { dryRun: false, expired: expired.length, results, executionSteps };
}
