-- Withdrawal Subflow: the SkillsFuture Credit claims the flow cancelled or tried to (user rule 2026-12-21).
-- One row per claim ID: it stops a repeated request cancelling a claim or emailing the learner twice.
-- Twin of WITHDRAWAL_SFC_CANCEL_SCHEMA_SQL in lib/reschedule/withdrawalSfcClaimRule.ts; the app also
-- creates it on first use (lib/reschedule/withdrawalSfcClaim.ts). Safe to run twice.

CREATE TABLE IF NOT EXISTS withdrawal_sfc_cancel (
  claim_id TEXT PRIMARY KEY,
  course_run_id TEXT NOT NULL,
  learner_email TEXT,
  nric_masked TEXT,
  source TEXT,
  cancel_code TEXT,
  status TEXT NOT NULL,
  message TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  cancelled_at TIMESTAMPTZ,
  learner_notified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS withdrawal_sfc_cancel_run_idx ON withdrawal_sfc_cancel (course_run_id);
