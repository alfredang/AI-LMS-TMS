-- Enhanced SFEC (SkillsFuture Enterprise Credit) claims, recorded by Finance (Finance -> Claim Management -> Enhanced SFEC Claim).
-- One claim per employer and course run, with its trainees (by SSG enrolment ID).
-- Also created on first use by lib/finance/sfecClaims.ts (migrations do not run on deploy). Idempotent.
CREATE TABLE IF NOT EXISTS sfec_claim (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id TEXT NOT NULL UNIQUE,
  scheme TEXT NOT NULL DEFAULT 'Enhanced SFEC',
  course_run_id TEXT NOT NULL DEFAULT '',
  course_code TEXT NOT NULL DEFAULT '',
  course_title TEXT NOT NULL DEFAULT '',
  course_start_date DATE,
  course_end_date DATE,
  employer_name TEXT NOT NULL DEFAULT '',
  employer_uen TEXT NOT NULL DEFAULT '',
  offset_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  available_for_payout NUMERIC(10,2) NOT NULL DEFAULT 0,
  amount_disbursed NUMERIC(10,2) NOT NULL DEFAULT 0,
  claim_status TEXT NOT NULL DEFAULT 'Processing',
  lapse_date DATE,
  invoice_ref TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sfec_claim_run_idx ON sfec_claim (course_run_id);

CREATE TABLE IF NOT EXISTS sfec_claim_trainee (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sfec_claim_id UUID NOT NULL REFERENCES sfec_claim(id) ON DELETE CASCADE,
  enrolment_id TEXT NOT NULL,
  trainee_name TEXT NOT NULL DEFAULT '',
  trainee_nric TEXT NOT NULL DEFAULT '',
  claim_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  claim_status TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  position INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (sfec_claim_id, enrolment_id)
);
CREATE INDEX IF NOT EXISTS sfec_claim_trainee_enrolment_idx ON sfec_claim_trainee (enrolment_id);
ALTER TABLE sfec_claim ADD COLUMN IF NOT EXISTS sfec_invoice_id TEXT;
ALTER TABLE sfec_claim ADD COLUMN IF NOT EXISTS sfec_invoice_doc_number TEXT;
ALTER TABLE sfec_claim ADD COLUMN IF NOT EXISTS sfec_invoice_at TIMESTAMPTZ;
ALTER TABLE sfec_claim ADD COLUMN IF NOT EXISTS sfec_invoice_result JSONB;
ALTER TABLE sfec_claim ADD COLUMN IF NOT EXISTS finance_emailed_at TIMESTAMPTZ;
ALTER TABLE sfec_claim ADD COLUMN IF NOT EXISTS company_emailed_at TIMESTAMPTZ;
ALTER TABLE sfec_claim ADD COLUMN IF NOT EXISTS sfec_invoice_drive_file_id TEXT;
ALTER TABLE sfec_claim ADD COLUMN IF NOT EXISTS sfec_invoice_drive_web_view_link TEXT;
