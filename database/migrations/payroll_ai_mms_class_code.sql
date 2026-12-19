-- Non-WSQ payroll rows created from ai-mms (lib/payroll/aiMmsAutoCreate.ts).
-- Each ai-mms class code gets at most one payroll_manual_class row (the ON CONFLICT target).
-- Used to run from the request path on every call; now applied once by hand, like the other
-- migrations in this folder. Idempotent.
--
-- Run STEP 1 inside a transaction if you like; run STEP 2 on its own, outside any transaction
-- (CREATE INDEX CONCURRENTLY cannot run inside one). Check first that no duplicate code exists:
--   SELECT ai_mms_class_code, count(*) FROM payroll_manual_class
--    WHERE ai_mms_class_code IS NOT NULL GROUP BY 1 HAVING count(*) > 1;   -- must return no rows

-- STEP 1
ALTER TABLE public.payroll_manual_class ADD COLUMN IF NOT EXISTS ai_mms_class_code TEXT;

-- STEP 2 (run alone, outside a transaction)
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS payroll_manual_class_ai_mms_code_key
  ON public.payroll_manual_class (ai_mms_class_code)
  WHERE ai_mms_class_code IS NOT NULL;
