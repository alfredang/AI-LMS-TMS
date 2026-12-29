-- Certificate Request Agentic Flow: one row per Certificate Request form received from the storefront.
-- Twin of CERTIFICATE_REQUEST_SCHEMA_SQL (lib/certificates/certificateRequestRule.ts); the app creates it on first use.
CREATE TABLE IF NOT EXISTS certificate_request (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source TEXT NOT NULL DEFAULT 'ai-mms',
  source_site TEXT NOT NULL,
  source_id BIGINT NOT NULL,
  learner_name TEXT NOT NULL,
  email TEXT NOT NULL,
  course_title TEXT NOT NULL,
  course_code TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  state TEXT NOT NULL DEFAULT 'received' CHECK (state IN ('received', 'waiting', 'sent', 'review')),
  step TEXT,
  reason TEXT,
  enrollment_id UUID,
  course_run_id TEXT,
  matched_by TEXT,
  matched_at TIMESTAMPTZ,
  certificate_sent_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  claimed_at TIMESTAMPTZ,
  alerted_reason TEXT,
  alerted_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source, source_site, source_id)
);
CREATE INDEX IF NOT EXISTS certificate_request_open_idx ON certificate_request (state, created_at);
