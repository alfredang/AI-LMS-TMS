-- Merge log for duplicate learner accounts (user rule, 2026-12-10).
-- Written by lib/account/mergeAccounts.ts (trainer Merge on the grading roster and the hourly
-- auto_merge_duplicate_learners job); the app also creates it on first use (ensureAccountMergeTable).
-- `backup` holds the deleted account and every row the merge removed or changed, for a manual restore.
-- No foreign keys: the merged account is deleted, and a kept account may be merged again later.
CREATE TABLE IF NOT EXISTS account_merge (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kept_user_id   uuid NOT NULL,
  merged_user_id uuid NOT NULL,
  merged_email   text,
  merged_name    text,
  course_run_id  uuid,
  mode           text NOT NULL CHECK (mode IN ('auto', 'manual')),
  match_kind     text,
  actor_user_id  uuid,
  counts         jsonb NOT NULL DEFAULT '{}'::jsonb,
  backup         jsonb NOT NULL DEFAULT '{}'::jsonb,
  merged_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_merge_kept_idx ON account_merge (kept_user_id);
CREATE INDEX IF NOT EXISTS account_merge_run_idx ON account_merge (course_run_id);
CREATE INDEX IF NOT EXISTS account_merge_email_idx ON account_merge (lower(merged_email));
