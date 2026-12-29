/**
 * The Stop and Resume buttons of the Execution tab (user request, 2026-12-22). The browser names a workflow and
 * an execution; the records to stop are read here again, never taken from the browser. Rule and wording:
 * ./workflowExecutionRule.ts; how the work itself is held back: ./workflowStop.ts.
 */
import pool from '@/lib/db';
import { ensureColumns } from '../dbSchemaGuard';
import type { WorkflowExecution } from './workflowExecutionRule';
import { loadExecutionsWithKeys } from './workflowExecutions';
import { clearStop, saveStop } from './workflowStop';
import { COMPANY_TPG_VERIFICATION_PENDING } from '../orderIntake/orderEnrolmentResultRule';

export type StopActionResult = { ok: true } | { ok: false; status: 404 | 409; error: string };

const idsOf = (e: WorkflowExecution, kind: string) => (e.stopKeys ?? []).filter((k) => k.startsWith(`${kind}:`)).map((k) => k.slice(kind.length + 1));

async function pauseInvitations(classId: string, paused: boolean): Promise<void> {
  await ensureColumns(pool, 'course_run', { invitation_paused: 'boolean DEFAULT false' });
  await pool.query(`UPDATE course_run SET invitation_paused = $2 WHERE id = $1::uuid`, [classId, paused]);
}

export async function changeExecution(workflow: string, id: string, action: 'stop' | 'resume', userId: string | null): Promise<StopActionResult> {
  const execution = (await loadExecutionsWithKeys(workflow)).executions.find((e) => e.id === id);
  if (!execution?.stopKeys?.length) return { ok: false, status: 404, error: 'This execution is no longer in the list. Press Refresh.' };
  if (action === 'stop' && execution.status !== 'processing') return { ok: false, status: 409, error: 'Only an execution that is Processing can be stopped. Press Refresh.' };
  if (action === 'resume' && (execution.status !== 'stopped' || execution.kind === 'run')) return { ok: false, status: 409, error: 'This execution cannot be resumed. Press Refresh.' };

  if (action === 'stop') {
    const name = userId ? (await pool.query(`SELECT COALESCE(NULLIF(TRIM(full_name), ''), email) AS name FROM app_user WHERE id::text = $1`, [userId])).rows[0]?.name : null;
    await saveStop(execution.stopKeys, name ?? null);
    for (const classId of idsOf(execution, 'trainer')) await pauseInvitations(classId, true);
    return { ok: true };
  }
  await clearStop(execution.stopKeys);
  for (const classId of idsOf(execution, 'trainer')) {
    await pauseInvitations(classId, false);
    const { inviteTrainerForClassSoon } = await import('../trainers/trainerInvitationTrigger');
    inviteTrainerForClassSoon(classId, 'resumed on the Execution tab');
  }
  for (const responseId of idsOf(execution, 'feedback')) {
    const { postReviewSoon } = await import('../feedback/storefrontReview');
    postReviewSoon(responseId);
  }
  for (const requestId of idsOf(execution, 'cert')) {
    const { processCertificateRequestSoon } = await import('../certificates/certificateRequests');
    processCertificateRequestSoon(requestId);
  }
  const orders = idsOf(execution, 'order'); const applications = idsOf(execution, 'ca');
  if (orders.length || applications.length) setImmediate(() => { carryOn(orders, applications).catch((e) => console.error('[workflow-stop] resume:', e?.message)); });
  return { ok: true };
}

/**
 * An order has no schedule of its own, so Resume starts it again: its enrolled or released company learners go
 * through the company pipeline (which runs the order flow itself), any other order through the order flow.
 */
async function carryOn(orders: string[], applications: string[]): Promise<void> {
  const learners = (await pool.query<{ id: string; order_id: string | null }>(`SELECT id::text, order_intake_id::text AS order_id FROM public.company_application
     WHERE (order_intake_id = ANY($1::uuid[]) OR id = ANY($2::uuid[])) AND ca_cancelled_at IS NULL AND billed_manually IS NOT TRUE
       AND LOWER(COALESCE(auto_enrol_status, '')) IN ('pending', 'enroled', 'grant_found', $3)`,
    [orders, applications, COMPANY_TPG_VERIFICATION_PENDING])
    .catch((e) => { if (e?.code === '42P01') return { rows: [] }; throw e; })).rows;
  const { runOrderIntake } = await import('../orderIntake/orderIntake');
  for (const intakeId of orders.filter((o) => !learners.some((l) => l.order_id === o))) {
    await runOrderIntake({ dryRun: false, intakeId, pull: false }).catch((e: any) => console.error('[workflow-stop] order not carried on:', e?.message));
  }
  if (learners.length) {
    const { bulkProcessCompanyApplications } = await import('../autoEnrolCompanyApplications');
    await bulkProcessCompanyApplications(learners.map((l) => l.id));
  }
}
