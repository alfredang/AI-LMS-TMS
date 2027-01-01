import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import {
  loadTrainingProviderEmailConfig,
  sendNextTrainerInvitationForCourseRun,
  sendExhaustedListAlert,
  NOBODY_LEFT_TO_INVITE,
  TrainerInvitationSendResult,
} from '../../../lib/trainerInvitationSender';
import { runHasLearnersSql } from '../../../lib/class/confirmedClassRule';
import { ensureCourseDefaultTrainerSchema } from '../../../lib/trainers/courseDefaultTrainer';
import { expireUnansweredInvitations } from '../../../lib/trainers/expireTrainerInvitations';
import {
  classHasTrainerFallbackSql, invitationExpiredSql, pendingInvitationSql, resolveClassHasTrainerSql, TRAINER_INVITATION_WINDOW_DAYS,
} from '../../../lib/trainers/trainerInvitationTriggerRule';
import { runStopRequested } from '../../../lib/sop/workflowStop';
import type { ExecutionStep } from '../../../lib/sop/workflowExecutionRule';
import { expiredStep, invitationSteps } from '../../../lib/trainers/trainerEmailLogRule';

/**
 * External API — Auto Send Trainer Invitations
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * SCHEDULE: The SCHEDULE trigger of the Trainer Assignment Agentic Flow (user rule, 2026-12-17):
 *           every Monday 10:00 AM SGT, the classes starting in the next 2 weeks that still have no
 *           confirmed trainer. Window = `days_in_advance` on the scheduler_config row (default 14 days).
 *           The EVENT trigger (lib/trainers/trainerInvitationTrigger.ts) is the preferred one: it invites a
 *           class the moment a learner is added to it while it has no confirmed trainer, however far ahead.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * FLOW:
 *   1. Find every upcoming course_run whose start_date is within the
 *      configured window (today → today + N days) AND has no trainer: none on the
 *      TMS (course_run_trainer, assigned_trainer_*) or TPGateway (tpg_assigned_trainer_*),
 *      the database's Confirmed definition (classHasTrainerSql).
 *   2. For each eligible run, delegate to `sendNextTrainerInvitationForCourseRun`
 *      which invites the class's next stage of approved trainers at the same time
 *      (lib/trainers/invitationStageRule.ts).
 *   3. Aggregate per-run results and return a summary.
 *
 * Safe to run repeatedly — idempotent via the pending/declined skip-sets
 * inside the shared helper.
 *
 * POST /api/external/auto-send-trainer-invitations
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body: { dryRun?: boolean }. dryRun defaults to TRUE: a preview that sends nothing. Send
 *       { "dryRun": false } to run the sweep for real.
 */

const DEFAULT_WINDOW_DAYS = TRAINER_INVITATION_WINDOW_DAYS;

interface AutomationSummary {
  runId: string;
  startedAt: string;
  windowDays: number;
  minLeadDays: number;
  totalEligible: number;
  sent: number;
  skipped: number;
  errors: number;
  results: TrainerInvitationSendResult[];
  /** The Execution tab's steps: which trainer was emailed, and when. */
  executionSteps?: ExecutionStep[];
}

// ── Per-row log table ────────────────────────────────────────────────────────
// Mirrors the pattern used by upcoming_course_runs_log / trainer_folder_logs:
// one row per course run processed in a single sweep, tagged by a shared
// run_id so the view can group batches.
async function ensureLogTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS auto_send_trainer_invitation_log (
      id               SERIAL PRIMARY KEY,
      run_id           TEXT NOT NULL,
      created_at       TIMESTAMPTZ DEFAULT NOW(),
      course_run_uuid  UUID,
      course_run_id    TEXT,
      course_title     TEXT,
      trainer_name     TEXT,
      trainer_email    TEXT,
      status           TEXT NOT NULL,
      message          TEXT
    )
  `);
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_auto_send_trainer_invitation_log_run_id
     ON auto_send_trainer_invitation_log(run_id, created_at DESC)`
  );
}

async function insertLogRow(runId: string, result: TrainerInvitationSendResult) {
  try {
    await pool.query(
      `INSERT INTO auto_send_trainer_invitation_log
         (run_id, course_run_uuid, course_run_id, course_title,
          trainer_name, trainer_email, status, message)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        runId,
        result.courseRunUuid || null,
        result.courseRunId || null,
        result.courseTitle || null,
        result.trainerName || null,
        result.trainerEmail || null,
        result.status,
        result.message || null,
      ]
    );
  } catch (err) {
    // Never let logging kill the sweep.
    console.error('❌ [auto-send-trainer-invitations] insertLogRow failed:', err);
  }
}

/**
 * Read `days_in_advance` from scheduler_config so admins can tune the
 * lookahead window from the Task Scheduler UI without code changes.
 */
async function getWindowDays(): Promise<number> {
  try {
    const res = await pool.query<{ days_in_advance: number | null }>(
      `SELECT days_in_advance FROM scheduler_config WHERE id = 'auto_send_trainer_invitations' LIMIT 1`
    );
    const n = res.rows[0]?.days_in_advance;
    if (typeof n === 'number' && n > 0) return n;
  } catch {
    // Table may not exist yet on first boot — fall back to default.
  }
  return DEFAULT_WINDOW_DAYS;
}

/**
 * Minimum lead time (days) before class start for the sweep to still invite,
 * configured on the Training Provider settings. The lower bound of the eligibility
 * window is start_date >= today + this value. Default 1 = skip same-day starts
 * (only invite for tomorrow onward) so trainers have time to accept and prepare.
 */
async function getMinLeadDays(): Promise<number> {
  try {
    const res = await pool.query<{ trainer_invitation_min_lead_days: number | null }>(
      `SELECT trainer_invitation_min_lead_days FROM training_provider ORDER BY id LIMIT 1`
    );
    const n = res.rows[0]?.trainer_invitation_min_lead_days;
    if (typeof n === 'number' && n >= 0) return n;
  } catch {
    // Column/table may not exist yet on first boot — fall back to default.
  }
  return 1;
}

// ── Eligible classes ─────────────────────────────────────────────────────────
// Lower bound = today + minLeadDays (default 1 → excludes same-day starts so the
// trainer has time to respond/prepare). Upper bound = today + windowDays.
// $1 = minLeadDays, $2 = windowDays. Shared by the real sweep and the preview.
// `hasTrainerSql` = resolveClassHasTrainerSql(pool, 'cr') (the inline twin by default).
export function eligibleRunsSql(columns: string, hasTrainerSql: string = classHasTrainerFallbackSql('cr')): string {
  return `SELECT ${columns}
     FROM course_run cr
     WHERE cr.start_date >= (NOW() AT TIME ZONE 'Asia/Singapore')::date + ($1::int * INTERVAL '1 day')
       AND cr.start_date <= (NOW() AT TIME ZONE 'Asia/Singapore')::date + ($2::int * INTERVAL '1 day')
       AND COALESCE(cr.invitation_paused, false) = false
       AND COALESCE(cr.is_deleted, false) = false
       AND COALESCE(cr.class_status::text, '') <> 'Cancelled'
       -- A class needs its SSG course run ID before a trainer is invited (user rule, 2026-12-17).
       AND cr.course_run_id ~ '^[0-9]{5,10}$'
       -- No trainer on the TMS or TPGateway (the same test as Confirmed and the Admin Calendar).
       AND NOT ${hasTrainerSql}
       -- One stage at a time: the next one only after every invitation out was answered or expired.
       AND NOT ${pendingInvitationSql('cr')}
       AND ${runHasLearnersSql('cr')}
     ORDER BY cr.start_date ASC`;
}

/**
 * Read-only preview of the sweep (dryRun): the invitations a real run would expire and the classes
 * it would invite a trainer for. Sends nothing and writes nothing (no log rows, no expiry).
 * A pending invitation past its last day counts as expired here, as the real run expires it first.
 */
export async function previewAutomation() {
  const windowDays = await getWindowDays();
  const minLeadDays = await getMinLeadDays();
  const hasTrainerSql = await resolveClassHasTrainerSql(pool, 'cr');
  const expiring = await pool.query(
    `SELECT ti.course_run_id::text AS course_run_uuid, ti.trainer_name
       FROM trainer_invitation ti
      WHERE ti.status = 'pending' AND ${invitationExpiredSql('ti')}
        -- Same as expireUnansweredInvitations: a class that has a trainer keeps its invitation.
        AND EXISTS (SELECT 1 FROM course_run cr WHERE cr.id = ti.course_run_id AND NOT ${hasTrainerSql})`
  ).catch(() => ({ rows: [] as Array<{ course_run_uuid: string; trainer_name: string }> }));
  const expiringRuns = new Set(expiring.rows.map((r) => r.course_run_uuid));
  // The classes whose only pending invitation expires now become eligible too.
  const eligible = await pool.query(
    `${eligibleRunsSql(`cr.id::text AS id, cr.course_run_id, cr.start_date::text AS start_date,
        (SELECT c.title FROM course c WHERE c.id = cr.course_id) AS course_title`, hasTrainerSql)}`,
    [minLeadDays, windowDays]
  );
  return {
    dryRun: true as const,
    windowDays,
    minLeadDays,
    wouldExpire: expiring.rows.length,
    wouldInviteFor: eligible.rows.length,
    note: expiringRuns.size
      ? `${expiringRuns.size} class(es) with an expiring invitation are not in wouldInviteFor; a real run invites their next stage too.`
      : undefined,
    classes: eligible.rows,
  };
}

// ── Global in-flight lock ─────────────────────────────────────────────────────
const g = globalThis as unknown as { __trainerInvitationsRunning?: boolean };
if (g.__trainerInvitationsRunning === undefined) g.__trainerInvitationsRunning = false;

export async function runAutomation(): Promise<AutomationSummary> {
  if (g.__trainerInvitationsRunning) {
    console.warn('[auto-send-trainer-invitations] Another run is already in progress — skipping');
    return { runId: '', startedAt: '', windowDays: 0, minLeadDays: 0, totalEligible: 0, sent: 0, skipped: 0, errors: 0, results: [] };
  }
  g.__trainerInvitationsRunning = true;
  try {
    return await _runAutomationInner();
  } finally {
    g.__trainerInvitationsRunning = false;
  }
}

async function _runAutomationInner(): Promise<AutomationSummary> {
  await ensureLogTable();
  // The default trainer is invited first, never assigned without asking (user rule, 2026-12-17).
  await ensureCourseDefaultTrainerSchema().catch((e) => console.warn('[auto-send-trainer-invitations] default-trainer schema:', e instanceof Error ? e.message : e));

  const runId = `trainer_invite_${Date.now()}`;
  const startedAt = new Date().toISOString();
  const executionSteps: ExecutionStep[] = [];
  // Ensure the min-lead column exists before we read it (idempotent).
  await pool.query(`ALTER TABLE training_provider ADD COLUMN IF NOT EXISTS trainer_invitation_min_lead_days INTEGER DEFAULT 1`);
  const windowDays = await getWindowDays();
  const minLeadDays = await getMinLeadDays();

  console.log(`📨 [auto-send-trainer-invitations] starting ${runId} — window: ${minLeadDays}–${windowDays} days ahead`);

  // Preload training provider config once so we don't refetch per row.
  const tp = await loadTrainingProviderEmailConfig();
  if (!tp) {
    throw new Error('Training provider Gmail OAuth is not configured');
  }

  // Eligible course runs: start_date in the lookahead window, no locally
  // assigned trainer, and at least one confirmed enrolment.
  // Ensure invitation_paused column exists (idempotent)
  await pool.query(`ALTER TABLE course_run ADD COLUMN IF NOT EXISTS invitation_paused BOOLEAN DEFAULT false`);

  // ── No answer in time: the invitation expires ─────────────────────────────
  // The daily job expire_trainer_invitations does this every morning; the sweep applies the same
  // rule first so it never waits on an expired invitation (user rule, 2026-12-17;
  // invitationExpired in lib/trainers/trainerInvitationTriggerRule.ts). The cascade below then
  // invites the next stage.
  try {
    const expired = await expireUnansweredInvitations();
    for (const row of expired) {
      executionSteps.push(expiredStep(row, new Date()));
      await insertLogRow(runId, {
        status: 'invitation_expired',
        courseRunUuid: row.course_run_id,
        courseRunId: row.external_run_id,
        trainerName: row.trainer_name,
        trainerEmail: row.trainer_email,
        message: 'No answer in time: invitation expired; the next stage is invited once nobody else is left to answer',
      } as unknown as TrainerInvitationSendResult);
    }
  } catch (expErr) {
    console.error('❌ [auto-send-trainer-invitations] expiry pass failed:', expErr);
  }

  const eligibleRes = await pool.query(eligibleRunsSql('cr.id', await resolveClassHasTrainerSql(pool, 'cr')), [minLeadDays, windowDays]);

  const results: TrainerInvitationSendResult[] = [];
  let sent = 0;
  let skipped = 0;
  let errors = 0;

  // If the eligibility query returned zero rows we still want a placeholder
  // log row so admins can see the sweep fired but had nothing to do.
  if (eligibleRes.rows.length === 0) {
    await insertLogRow(runId, {
      status: 'skipped_all_invited',
      courseRunUuid: '',
      message: 'No eligible upcoming course runs missing a local trainer in the window.',
    });
  }

  for (const row of eligibleRes.rows) {
    if (await runStopRequested()) break;   // stopped on the Execution tab (lib/sop/workflowStop.ts)
    try {
      const result = await sendNextTrainerInvitationForCourseRun({
        courseRunUuid: row.id,
        tp,
      });
      results.push(result);
      executionSteps.push(...invitationSteps(result, new Date()));
      await insertLogRow(runId, result);

      if (result.status === 'sent') {
        sent++;
      } else if (result.status === 'error') {
        errors++;
      } else {
        skipped++;
        // This run was eligible (no local trainer) yet the cascade had no one
        // left to invite → possibly exhausted (all declined). The alert helper
        // verifies the true exhausted condition, dedupes, and no-ops without
        // recipients configured.
        // No approved trainer at all counts too (user rule, 2026-12-18: staff hear about every class nobody can take).
        if (NOBODY_LEFT_TO_INVITE.has(result.status)) {
          const alert = await sendExhaustedListAlert(row.id, tp);
          if (alert.status === 'sent') {
            console.log(`🚨 [auto-send-trainer-invitations] exhausted-alert sent for course_run=${row.id}`);
            await insertLogRow(runId, {
              status: 'exhausted_alert_sent',
              courseRunUuid: row.id,
              courseRunId: result.courseRunId,
              courseTitle: result.courseTitle,
              message: `Invite list exhausted — alerted ${(alert.recipients || []).join(', ')}`,
            });
          }
        }
      }
    } catch (err) {
      errors++;
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`❌ [auto-send-trainer-invitations] course_run ${row.id} failed:`, msg);
      const errResult: TrainerInvitationSendResult = {
        status: 'error',
        courseRunUuid: row.id,
        message: msg,
      };
      results.push(errResult);
      executionSteps.push(...invitationSteps(errResult, new Date()));
      await insertLogRow(runId, errResult);
    }
  }

  if (!executionSteps.length) executionSteps.push({ name: 'No class needs an invitation', status: 'completed', detail: `Classes starting in the next ${windowDays} days` });

  const summary: AutomationSummary = {
    runId,
    startedAt,
    windowDays,
    minLeadDays,
    totalEligible: eligibleRes.rows.length,
    sent,
    skipped,
    errors,
    results,
    executionSteps,
  };

  console.log(
    `📨 [auto-send-trainer-invitations] done ${runId} — eligible=${summary.totalEligible} sent=${sent} skipped=${skipped} errors=${errors}`
  );

  return summary;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const apiKey = req.headers['x-api-key'];
  const validKey = process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT;
  if (!validKey) {
    console.error('❌ EXTERNAL_API_KEY_FOR_CLAWDBOT is not configured');
    return res.status(500).json({ success: false, error: 'API key not configured on server' });
  }
  if (!apiKey || apiKey !== validKey) {
    return res.status(401).json({ success: false, error: 'Invalid or missing API key' });
  }

  try {
    // dryRun defaults to true (2026-12-17: a {"dryRun":true} preview call sent 17 real invitations
    // because this endpoint ignored the flag). Only an explicit dryRun:false sends. The Scheduler and
    // the admin Run buttons call runAutomation() directly and are not affected.
    if (req.body?.dryRun !== false) {
      return res.status(200).json({ success: true, ...(await previewAutomation()) });
    }
    const summary = await runAutomation();
    return res.status(200).json({ success: true, dryRun: false, ...summary });
  } catch (err) {
    console.error('❌ auto-send-trainer-invitations error:', err);
    return res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : 'Internal server error',
    });
  }
}
