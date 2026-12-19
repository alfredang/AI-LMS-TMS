-- Audit log for learner-count changes made by Apply on the Payroll page (lib/payroll/aiMmsAttendanceApply.ts).
-- One row per change: old and new learner count and payout. Used to be created on every Apply request;
-- now applied once by hand, like the other migrations in this folder. Idempotent.
CREATE TABLE IF NOT EXISTS public.payroll_manual_pax_log (
  id bigserial PRIMARY KEY,
  manual_class_id uuid NOT NULL,
  old_num_learners int,
  new_num_learners int,
  old_estimated_payout numeric,
  new_estimated_payout numeric,
  source text NOT NULL DEFAULT 'ai_mms',
  run_at timestamptz NOT NULL DEFAULT now()
);
