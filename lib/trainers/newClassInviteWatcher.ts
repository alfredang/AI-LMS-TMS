/**
 * Finds a class with a confirmed learner, no trainer and no open invitation (a new one, or one whose
 * trainer or invitation was withdrawn), and runs the event
 * trigger for it (rule: ./newClassInviteRule.ts). Started once per process by instrumentation.ts,
 * where the Scheduler runs (never on a developer's machine), like the payroll class trigger. It is not
 * a Scheduler job: it follows the switch of Auto Send Trainer Invitations.
 */
import pool from '../db';
import { TRAINER_INVITATION_TASK_ID, resolveClassHasTrainerSql } from './trainerInvitationTriggerRule';
import { NEW_CLASS_INVITE_EVERY_MS, NEW_CLASS_INVITE_RETRY_MS, newClassesToInviteSql } from './newClassInviteRule';

export interface NewClassInvitePass { found: number; invited: number; skipped?: 'job_off' }

/** One pass. A class that fails is logged and looked at again on the next pass. */
export async function inviteForNewClasses(): Promise<NewClassInvitePass> {
  const job = (await pool.query(`SELECT enabled FROM scheduler_config WHERE id = $1`, [TRAINER_INVITATION_TASK_ID])).rows[0];
  if (job?.enabled !== true) return { found: 0, invited: 0, skipped: 'job_off' };
  const { ensureTrainerInvitationTable, ensureExhaustedAlertColumn } = await import('../trainerInvitations');
  await ensureTrainerInvitationTable((sql, params) => pool.query(sql, params));
  await ensureExhaustedAlertColumn((sql) => pool.query(sql));
  const { rows } = await pool.query<{ id: string; course_run_id: string }>(
    newClassesToInviteSql(await resolveClassHasTrainerSql(pool, 'cr')));
  if (rows.length === 0) return { found: 0, invited: 0 };
  const { inviteTrainerForClassNow } = await import('./trainerInvitationTrigger');
  let invited = 0;
  for (const row of rows) {
    try {
      const r = await inviteTrainerForClassNow(row.id, 'class with a confirmed learner, no trainer and no open invitation');
      if (r.status === 'sent') invited++;
    } catch (e) {
      console.warn(`[newClassInviteWatcher] run ${row.course_run_id} failed:`, e instanceof Error ? e.message : e);
    }
  }
  return { found: rows.length, invited };
}

const g = globalThis as unknown as { __newClassInviteWatcher?: { running: boolean } };

/** Start once per process. The first look is two minutes after start-up, then every five minutes. */
export function startNewClassInviteWatcher(): void {
  if (g.__newClassInviteWatcher) return;
  const state: { running: boolean } = { running: false };
  g.__newClassInviteWatcher = state;
  const arm = (ms: number) => {
    // Never keep the process alive for this timer alone.
    (setTimeout(() => { void tick(); }, ms) as { unref?: () => void }).unref?.();
  };
  const tick = async () => {
    if (state.running) return;
    state.running = true;
    let next = NEW_CLASS_INVITE_EVERY_MS;
    try {
      const r = await inviteForNewClasses();
      if (r.found) console.log(`[newClassInviteWatcher] ${r.found} class(es) without an invitation, ${r.invited} invited`);
    } catch (e) {
      console.warn('[newClassInviteWatcher] failed:', e instanceof Error ? e.message : e);
      next = NEW_CLASS_INVITE_RETRY_MS;
    } finally {
      state.running = false;
      arm(next);
    }
  };
  arm(2 * 60_000);
  console.log('[newClassInviteWatcher] started');
}
