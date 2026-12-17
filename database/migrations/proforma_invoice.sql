-- Proforma Invoice Subflow (user rule, 2026-12-18): one proforma, a QuickBooks Estimate whose PDF is stored
-- here (no Google Doc template, no Google Drive copy), opened by a signed link, listed on the learner's
-- Billing History. Made by the SWDA / IBF Personal form when the learner uses SkillsFuture Credit, and
-- for an enrolment (Assign Learners, Auto Create Learners, the 4 AM sweep, Finance → Generate).
-- The form records the learner's SkillsFuture Credit claim here once SSG has checked it.
-- Runtime twin: ensureProformaInvoiceTable() in lib/proforma/proformaStore.ts. Idempotent.
CREATE TABLE IF NOT EXISTS proforma_invoice (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  proforma_no          TEXT NOT NULL UNIQUE,
  source               TEXT NOT NULL,             -- personal_form | enrolment
  course_run_uuid      UUID,
  enrollment_id        UUID,
  user_id              UUID,
  learner_name         TEXT,
  learner_email        TEXT,
  nric                 TEXT,
  course_code          TEXT,
  course_title         TEXT,
  course_run_id        TEXT,
  fee                  NUMERIC(12,2),
  grant_amount         NUMERIC(12,2),
  gst                  NUMERIC(12,2),
  net_fee              NUMERIC(12,2),
  funding_level        TEXT,
  pdf                  BYTEA,
  sfc_claim_id         TEXT,
  sfc_claim_status     TEXT,
  sfc_claim_amount     NUMERIC(12,2),
  sfc_claim_verified   BOOLEAN,
  sfc_claim_note       TEXT,
  sfc_claim_checked_at TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_proforma_form_learner
  ON proforma_invoice (course_run_uuid, nric) WHERE source = 'personal_form';
CREATE UNIQUE INDEX IF NOT EXISTS uq_proforma_enrolment
  ON proforma_invoice (enrollment_id) WHERE source = 'enrolment';
CREATE INDEX IF NOT EXISTS idx_proforma_user ON proforma_invoice (user_id);
CREATE INDEX IF NOT EXISTS idx_proforma_email ON proforma_invoice (lower(learner_email));
-- 2026-12-18: the proforma is a QuickBooks Estimate (lib/proforma/proformaEstimate.ts); pdf holds QuickBooks' PDF of it.
ALTER TABLE proforma_invoice ADD COLUMN IF NOT EXISTS qbo_estimate_id TEXT;
ALTER TABLE proforma_invoice ADD COLUMN IF NOT EXISTS qbo_synced_at TIMESTAMPTZ;
