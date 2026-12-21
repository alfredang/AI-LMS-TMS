-- Stop on the Execution tab of the Agentic Workflows (user request, 2026-12-22): one row per record staff stopped
-- (da:<id>, order:<id>, run:<id> ...); Resume deletes it. honoured_at: when a running job saw the stop and ended.
-- Created by the app on first use (lib/sop/workflowStop.ts); this is its twin.
CREATE TABLE IF NOT EXISTS workflow_execution_stop (
  stop_key    TEXT PRIMARY KEY,
  stopped_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  stopped_by  TEXT,
  honoured_at TIMESTAMPTZ
);
