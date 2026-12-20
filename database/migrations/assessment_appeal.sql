-- Candidate assessment appeals lodged on the storefront (ai-mms /appeal/, user request 2026-12-20),
-- sent by ai-mms to POST /api/external/assessment-appeal. One row per storefront appeal (retries update it).
-- Also created on first use by lib/appeals/assessmentAppeals.ts (migrations do not run on deploy). Idempotent.
CREATE TABLE IF NOT EXISTS assessment_appeal (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source TEXT NOT NULL DEFAULT 'ai-mms',
  source_site TEXT NOT NULL,
  source_id BIGINT NOT NULL,
  candidate_name TEXT NOT NULL,
  nric TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  course_code TEXT NOT NULL DEFAULT '',
  course_title TEXT NOT NULL DEFAULT '',
  class_start_date TEXT NOT NULL DEFAULT '',
  class_end_date TEXT NOT NULL DEFAULT '',
  assessment_date DATE NOT NULL,
  assessment_time TEXT NOT NULL DEFAULT '',
  assessor_name TEXT NOT NULL,
  reasons TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Lodged',
  outcome TEXT NOT NULL DEFAULT '',
  outcome_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source, source_site, source_id)
);
CREATE INDEX IF NOT EXISTS assessment_appeal_email_idx ON assessment_appeal (lower(email));
CREATE INDEX IF NOT EXISTS assessment_appeal_course_idx ON assessment_appeal (course_code);
