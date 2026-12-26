-- One row per enrolment cancelled by the Enrollment Cancellation Agentic Flow (Execution tab).
-- Twin of ENROLMENT_CANCELLATION_SCHEMA_SQL (lib/enrolment/enrolmentCancellationRule.ts); the app creates it on first use.
CREATE TABLE IF NOT EXISTS enrolment_cancellation (
  id BIGSERIAL PRIMARY KEY,
  enrollment_id TEXT,
  course_run_uuid TEXT,
  course_run_id TEXT,
  enrolment_ref TEXT,
  learner_name TEXT,
  learner_email TEXT,
  course_title TEXT,
  source TEXT NOT NULL,
  cancelled_by TEXT,
  steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  email_to TEXT,
  email_cc TEXT,
  email_sent_at TIMESTAMPTZ,
  email_error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS enrolment_cancellation_started_idx ON enrolment_cancellation (started_at DESC);
