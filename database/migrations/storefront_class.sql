-- Non-WSQ (C-code) classes of the storefront on the LMS Admin Calendar (user request, 2026-12-28).
-- Twin of STOREFRONT_CLASS_SCHEMA_SQL in lib/storefrontClass/storefrontClassRule.ts, which the app
-- applies on first use; tests/storefront-class-rule.test.ts fails when the two differ.
CREATE TABLE IF NOT EXISTS storefront_class (
  site TEXT NOT NULL,
  run_id BIGINT NOT NULL,
  class_id TEXT NOT NULL,
  course_code TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  snapshot JSONB NOT NULL,
  version BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  event_ids JSONB NOT NULL DEFAULT '{}'::jsonb,
  guests JSONB NOT NULL DEFAULT '[]'::jsonb,
  meet_link TEXT,
  meet_setup TEXT,
  calendar_ok BOOLEAN,
  calendar_note TEXT,
  calendar_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (site, run_id)
);
CREATE INDEX IF NOT EXISTS idx_storefront_class_dates ON storefront_class (start_date, end_date) WHERE status = 'active';
