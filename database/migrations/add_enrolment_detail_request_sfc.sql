-- SWDA Personal Form (public /enrol/[runId]) asks a self-sponsored learner whether they will use
-- SkillsFuture Credit, the amount, and that their balance covers it (user rule, 2026-12-17).
-- Runtime twin: ensureEnrolmentDetailRequestTable() in lib/learner/enrolmentDetailRequest.ts.
-- Idempotent.
ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS uses_sfc BOOLEAN;
ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS sfc_amount NUMERIC(10,2);
ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS sfc_balance_checked BOOLEAN;
-- 2026-12-18: the claim step (lib/proforma/proformaRule.ts) records the learner's Claim ID, SSG's status
-- for it (verified = false when SSG could not answer) and the proforma the learner claimed against.
ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS sfc_claim_id TEXT;
ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS sfc_claim_status TEXT;
ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS sfc_claim_verified BOOLEAN;
ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS proforma_id UUID;
-- 2026-12-20: a website order whose Personal Form was skipped with SkillsFuture Credit = Yes gets its proforma
-- by email (lib/orderIntake/orderSfcProforma.ts); this is when it went, so it goes once.
ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS sfc_proforma_sent_at TIMESTAMPTZ;
