/**
 * Stop and Resume for the Execution tab (user request, 2026-12-22: "allow user to stop any processing flow.
 * The status will then change to Stopped"). Rule and wording: ./workflowExecutionRule.ts (applyStop, STOP_NOTES).
 *
 * A stop is one row of `workflow_execution_stop` per record (`da:<id>`, `order:<id>`, `run:<id>` ...). The code
 * that moves a record on asks here first, so a stop halts the work and not only the label:
 *   one record   isStopped(key) at its start, or notStoppedSql(...) in the query that picks the records;
 *   a job run    runStopRequested() before each item, so a run ends between items and never in the middle of
 *                a TPGateway, QuickBooks or email step.
 * The trainer flow keeps its own switch on the class (course_run.invitation_paused, "Pause invitations"), so
 * the two never disagree.
 *
 * Any new code that moves an application, order or form on by itself must ask first (tests/workflow-stop.test.ts).
 * A stop that cannot be read never holds work back: no application may be missed because of a database error.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import pool from '@/lib/db';
import type { ExecutionStop } from './workflowExecutionRule';

export const STOPPED_REASON = 'Stopped by staff on the Execution tab (Agentic Workflows): press Resume there to carry on.';

let ready: Promise<void> | null = null;
/** Twin: database/migrations/workflow_execution_stop.sql. */
export function ensureWorkflowStopTable(): Promise<void> {
  ready ??= (async () => {
    if ((await pool.query(`SELECT to_regclass('public.workflow_execution_stop') AS t`)).rows[0]?.t) return;
    await pool.query(`CREATE TABLE IF NOT EXISTS workflow_execution_stop (
      stop_key    TEXT PRIMARY KEY,
      stopped_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      stopped_by  TEXT,
      honoured_at TIMESTAMPTZ
    )`);
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

const warn = (what: string, e: unknown) => console.error(`[workflow-stop] ${what}:`, e instanceof Error ? e.message : e);

export async function loadStops(keys: string[]): Promise<Map<string, ExecutionStop>> {
  if (!keys.length) return new Map();
  await ensureWorkflowStopTable();
  const { rows } = await pool.query(`SELECT stop_key, stopped_at, stopped_by, honoured_at FROM workflow_execution_stop WHERE stop_key = ANY($1::text[])`, [keys]);
  return new Map(rows.map((r) => [r.stop_key as string, { at: r.stopped_at, by: r.stopped_by, honouredAt: r.honoured_at }]));
}

export async function isStopped(...keys: string[]): Promise<boolean> {
  try { return (await loadStops(keys)).size > 0; } catch (e) { warn('stop not read, the work goes on', e); return false; }
}

/** A WHERE condition that leaves out stopped records. `keySql` is code, e.g. `'da:' || da.id::text`, never user input. */
export async function notStoppedSql(keySql: string): Promise<string> {
  try { await ensureWorkflowStopTable(); } catch (e) { warn('stop table not ready, the work goes on', e); return 'TRUE'; }
  return `NOT EXISTS (SELECT 1 FROM workflow_execution_stop wes WHERE wes.stop_key = ${keySql})`;
}

/** A company application that came from an order stops with its order. */
export const companyStopKeySql = (alias: string) =>
  `CASE WHEN ${alias}.order_intake_id IS NOT NULL THEN 'order:' || ${alias}.order_intake_id::text ELSE 'ca:' || ${alias}.id::text END`;

export async function withoutStoppedCompanyApplications(ids: string[]): Promise<string[]> {
  if (!ids.length) return ids;
  try {
    const { rows } = await pool.query(`SELECT ca.id::text AS id FROM public.company_application ca
      WHERE ca.id = ANY($1::uuid[]) AND NOT (${await notStoppedSql(companyStopKeySql('ca'))})`, [ids]);
    const stopped = new Set(rows.map((r) => r.id as string));
    return stopped.size ? ids.filter((id) => !stopped.has(id)) : ids;
  } catch (e) { warn('stop not read, the work goes on', e); return ids; }
}

export async function saveStop(keys: string[], by: string | null): Promise<void> {
  await ensureWorkflowStopTable();
  await pool.query(`INSERT INTO workflow_execution_stop (stop_key, stopped_by) SELECT DISTINCT k, $2::text FROM unnest($1::text[]) k
    ON CONFLICT (stop_key) DO NOTHING`, [keys, by]);
}

export async function clearStop(keys: string[]): Promise<void> {
  await ensureWorkflowStopTable();
  await pool.query(`DELETE FROM workflow_execution_stop WHERE stop_key = ANY($1::text[])`, [keys]);
}

/* ---------- A job run ---------- */

/** One store for every bundle of this process: the Scheduler starts the run, the job's own code asks. */
const runContext: AsyncLocalStorage<string> = ((globalThis as any).__workflowRunContext ??= new AsyncLocalStorage<string>());

/** Runs `work` as the run `runKey` (null = not recorded, so it cannot be stopped). */
export const asStoppableRun = <T>(runKey: string | null, work: () => Promise<T>): Promise<T> => (runKey ? runContext.run(runKey, work) : work());

/** Ask before each item of a job: true once somebody stopped this run, which marks the stop as taken. */
export async function runStopRequested(): Promise<boolean> {
  const key = runContext.getStore();
  if (!key) return false;
  try {
    await ensureWorkflowStopTable();
    const { rowCount } = await pool.query(`UPDATE workflow_execution_stop SET honoured_at = COALESCE(honoured_at, NOW()) WHERE stop_key = $1`, [key]);
    if (rowCount) console.log(`[workflow-stop] ${key}: stopped by staff, the rest of this run is left out`);
    return !!rowCount;
  } catch (e) { warn('run stop not read, the run goes on', e); return false; }
}
