-- Scheduler hardening (2026-12-26). Twin of lib/scheduler/schedulerGuard.ts, which applies it at start-up.
-- The email template is used as a column name, so the database accepts a plain name only.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'scheduler_config_email_template_name'
                    AND conrelid = 'scheduler_config'::regclass) THEN
    UPDATE scheduler_config SET email_template = NULL WHERE email_template !~ '^[a-z][a-z_]{0,59}$';
    ALTER TABLE scheduler_config ADD CONSTRAINT scheduler_config_email_template_name
      CHECK (email_template IS NULL OR email_template ~ '^[a-z][a-z_]{0,59}$');
  END IF;
END $$;

-- Every change and Run Now on the Scheduler page, accepted or refused.
CREATE TABLE IF NOT EXISTS scheduler_audit (
  id          bigserial PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now(),
  user_id     text,
  ip          text,
  action      text NOT NULL,
  task_id     text,
  outcome     text NOT NULL,
  detail      jsonb
);
