-- Integration receipts and Calendar effects only. MMS sales records remain registration authority.
CREATE TABLE IF NOT EXISTS calendar_class_event (
  calendar_id text NOT NULL, class_key text NOT NULL, session_key text NOT NULL,
  event_id text NOT NULL, owned boolean NOT NULL DEFAULT false, schedule_hash text NOT NULL, basic_snapshot jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(calendar_id,class_key,session_key), UNIQUE(calendar_id,event_id)
);
ALTER TABLE calendar_class_event ADD COLUMN IF NOT EXISTS manual_cancelled_at timestamptz;
CREATE TABLE IF NOT EXISTS mms_calendar_cursor (
  scope text PRIMARY KEY, scan jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mms_calendar_receipt (
  scope text NOT NULL, item_id bigint NOT NULL, order_id bigint NOT NULL,
  source_modified_at text NOT NULL, source_hash text NOT NULL, receipt jsonb NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','applied','review','error','cancelled')),
  result jsonb, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(scope,item_id)
);
CREATE INDEX IF NOT EXISTS mms_calendar_receipt_state ON mms_calendar_receipt(scope,state,item_id);
CREATE TABLE IF NOT EXISTS mms_calendar_run (
  id uuid PRIMARY KEY, started_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
  status text NOT NULL DEFAULT 'running', report jsonb NOT NULL DEFAULT '{}'::jsonb
);
-- Deduplicated auxiliary output. Delivery is a separate worker, never part of event creation.
CREATE TABLE IF NOT EXISTS mms_calendar_email_output (
  scope text NOT NULL, email text NOT NULL, state text NOT NULL DEFAULT 'pending',
  source_item_id bigint NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz,
  PRIMARY KEY(scope,email)
);
CREATE TABLE IF NOT EXISTS mms_calendar_alert (
  scope text NOT NULL, issue_hash text NOT NULL, state text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
  PRIMARY KEY(scope,issue_hash)
);
