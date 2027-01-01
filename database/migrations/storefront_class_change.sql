-- Website reschedule and withdrawal requests recorded in the TMS (user request, 2026-12-21).
-- Twin of STOREFRONT_CLASS_CHANGE_SCHEMA_SQL in lib/reschedule/storefrontClassChangeRule.ts, which the app
-- applies on first use; tests/storefront-class-change-rule.test.ts fails when the two differ.
CREATE TABLE IF NOT EXISTS storefront_class_change (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL CHECK (kind IN ('reschedule', 'withdrawal')),
  source_site TEXT NOT NULL DEFAULT '',
  source_id TEXT NOT NULL,
  learner_name TEXT,
  learner_email TEXT,
  learner_phone TEXT,
  nric_masked TEXT,
  course_code TEXT,
  course_title TEXT,
  current_run_id TEXT,
  target_run_id TEXT,
  order_ref TEXT,
  net_amount_paid TEXT,
  sfc_claimed TEXT,
  refund_amount TEXT,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'completed', 'failed')),
  result_note TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  submitted_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (kind, source_site, source_id)
);
CREATE INDEX IF NOT EXISTS storefront_class_change_received_idx ON storefront_class_change (received_at DESC);
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS original_date TEXT;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS requested_date TEXT;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS follow_up JSONB;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS follow_up_steps JSONB;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS follow_up_tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS follow_up_started_at TIMESTAMPTZ;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS follow_up_cleaned_at TIMESTAMPTZ;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS follow_up_error TEXT;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS learner_email_to TEXT;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS learner_email_cc TEXT;
ALTER TABLE storefront_class_change ADD COLUMN IF NOT EXISTS learner_emailed_at TIMESTAMPTZ;
