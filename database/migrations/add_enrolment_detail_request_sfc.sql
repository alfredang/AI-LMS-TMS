-- Personal SWDA form (public /enrol/[runId]) asks a self-sponsored learner whether they will use
-- SkillsFuture Credit, the amount, and that their balance covers it (user rule, 2026-12-17).
-- Runtime twin: ensureEnrolmentDetailRequestTable() in lib/learner/enrolmentDetailRequest.ts.
-- Idempotent.
ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS uses_sfc BOOLEAN;
ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS sfc_amount NUMERIC(10,2);
ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS sfc_balance_checked BOOLEAN;
