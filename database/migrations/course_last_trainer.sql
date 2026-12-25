-- Default last trainer (user rule, 2026-12-20): a course may name one backup trainer who is always
-- the last of its approved trainers. They are invited only after every other approved trainer, and
-- since 2026-12-25 their invitation has the same reminder (day 3) and expiry (day 7) as every other
-- (lib/trainers/invitationStageRule.ts, database/migrations/trainer_invitation_stages.sql).
-- Idempotent. The app applies the same two statements on first use (lib/trainers/courseLastTrainer.ts).
ALTER TABLE course ADD COLUMN IF NOT EXISTS last_trainer_id UUID REFERENCES app_user(id) ON DELETE SET NULL;
ALTER TABLE trainer_invitation ADD COLUMN IF NOT EXISTS last_trainer BOOLEAN NOT NULL DEFAULT false;
