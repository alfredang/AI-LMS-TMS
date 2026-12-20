-- Default last trainer (user rule, 2026-12-20): a course may name one backup trainer who is always
-- the last of its approved trainers. They are invited only after every other approved trainer, and
-- their invitation never expires: it is reminded every 3 days until they accept or decline
-- (lib/trainers/approvedTrainerRankRule.ts, lib/trainers/trainerInvitationTriggerRule.ts).
-- Idempotent. The app applies the same two statements on first use (lib/trainers/courseLastTrainer.ts).
ALTER TABLE course ADD COLUMN IF NOT EXISTS last_trainer_id UUID REFERENCES app_user(id) ON DELETE SET NULL;
ALTER TABLE trainer_invitation ADD COLUMN IF NOT EXISTS last_trainer BOOLEAN NOT NULL DEFAULT false;
