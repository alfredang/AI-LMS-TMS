/**
 * Keeps one row per run of every Scheduler job that belongs to an Agentic Workflow, for the Execution tab
 * (rule: ./workflowExecutionRule.ts). Recording never fails, delays or changes the job itself: every error
 * here is logged and dropped.
 */
import pool from '@/lib/db';
import { EXECUTION_JOBS, EXECUTION_KEEP_DAYS, executionStatus, stepsFromJobResult } from './workflowExecutionRule';

let ready: Promise<void> | null = null;
/** Twin: database/migrations/workflow_execution.sql. */
export function ensureWorkflowExecutionTable(): Promise<void> {
  ready ??= (async () => {
    const found = await pool.query(`SELECT to_regclass('public.workflow_execution') AS t`);
    if (found.rows[0]?.t) return;
    await pool.query(`CREATE TABLE IF NOT EXISTS workflow_execution (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      job_id      TEXT NOT NULL,
      job_name    TEXT,
      trigger     TEXT NOT NULL DEFAULT 'schedule',
      status      TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'completed', 'failed')),
      started_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      finished_at TIMESTAMPTZ,
      steps       JSONB NOT NULL DEFAULT '[]'::jsonb
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS workflow_execution_job_idx ON workflow_execution (job_id, started_at DESC)`);
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

/** Call when a job starts; null when the job belongs to no workflow or the row could not be written. */
export async function startWorkflowExecution(job: { id: string; name: string }, trigger: 'schedule' | 'manual' = 'schedule'): Promise<string | null> {
  if (!EXECUTION_JOBS.has(job.id)) return null;
  try {
    await ensureWorkflowExecutionTable();
    await pool.query(`DELETE FROM workflow_execution WHERE job_id = $1 AND started_at < NOW() - ($2::int * INTERVAL '1 day')`, [job.id, EXECUTION_KEEP_DAYS]);
    const { rows } = await pool.query(`INSERT INTO workflow_execution (job_id, job_name, trigger) VALUES ($1, $2, $3) RETURNING id`, [job.id, job.name, trigger]);
    return rows[0].id;
  } catch (e) {
    console.warn(`[workflow-execution] start of ${job.id} not recorded:`, e instanceof Error ? e.message : e);
    return null;
  }
}

export async function finishWorkflowExecution(id: string | null, jobName: string, data: unknown, error?: string | null): Promise<void> {
  if (!id) return;
  try {
    const steps = stepsFromJobResult(jobName, data, error);
    await pool.query(`UPDATE workflow_execution SET status = $2, finished_at = NOW(), steps = $3::jsonb WHERE id = $1`,
      [id, executionStatus(steps), JSON.stringify(steps)]);
  } catch (e) {
    console.warn(`[workflow-execution] end of ${jobName} not recorded:`, e instanceof Error ? e.message : e);
  }
}
