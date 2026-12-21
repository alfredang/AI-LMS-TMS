-- Execution tab of the Agentic Workflows (user request, 2026-12-21): one row per run of each Scheduler job that
-- belongs to a workflow. Created by the app on first use (lib/sop/workflowExecutionLog.ts); this is its twin.
CREATE TABLE IF NOT EXISTS workflow_execution (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id      TEXT NOT NULL,
  job_name    TEXT,
  trigger     TEXT NOT NULL DEFAULT 'schedule',
  status      TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'completed', 'failed')),
  started_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  steps       JSONB NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX IF NOT EXISTS workflow_execution_job_idx ON workflow_execution (job_id, started_at DESC);
