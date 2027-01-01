-- LahLah Post free accounts for learners (rule: lib/lahlahPost/lahlahPostRule.ts).
-- Settings: Company Settings → Integrations → LahLah Post. Also created at first save by
-- pages/api/training-provider/update.ts.
ALTER TABLE training_provider ADD COLUMN IF NOT EXISTS lahlahpost_api_url text;
ALTER TABLE training_provider ADD COLUMN IF NOT EXISTS lahlahpost_api_key text;

-- One row per address LahLah Post has answered for, so each learner is sent once. Also created on first
-- use by lib/lahlahPost/registerLearners.ts. Safe to run repeatedly.
CREATE TABLE IF NOT EXISTS lahlahpost_registration (
  email         TEXT PRIMARY KEY,
  status        TEXT NOT NULL CHECK (status IN ('registered', 'invalid')),
  registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
