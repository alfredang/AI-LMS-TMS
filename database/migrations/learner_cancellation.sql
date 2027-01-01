-- Learner Cancellation Agentic Flow (user request, 2027-01-02). Created by the app on first use:
-- twin of LEARNER_CANCELLATION_SCHEMA_SQL in lib/enrolment/learnerCancellationRule.ts. Safe to run twice.
CREATE TABLE IF NOT EXISTS learner_cancellation (
  id BIGSERIAL PRIMARY KEY,
  course_run_uuid TEXT NOT NULL,
  course_run_id TEXT,
  course_title TEXT,
  start_date DATE,
  learner_name TEXT,
  learner_emails TEXT[] NOT NULL DEFAULT '{}',
  enrolment_ref TEXT,
  cause TEXT NOT NULL,
  cancelled_in TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',
  reason TEXT,
  steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  cleaned_at TIMESTAMPTZ,
  new_dates JSONB,
  course_link TEXT,
  email_to TEXT,
  email_cc TEXT,
  email_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS learner_cancellation_run_idx ON learner_cancellation (course_run_uuid) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS learner_cancellation_created_idx ON learner_cancellation (created_at DESC);
CREATE TABLE IF NOT EXISTS learner_cancellation_scan (
  scope TEXT PRIMARY KEY,
  first_scan_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_scan_at TIMESTAMPTZ,
  run_cancelled_seen INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS enrolment_invoice_snapshot (
  enrolment_ref TEXT PRIMARY KEY,
  invoices JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
