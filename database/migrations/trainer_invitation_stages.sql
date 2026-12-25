-- Trainer invitations in stages (user rule, 2026-12-25): default trainer, all starred trainers, all
-- other approved trainers, default last trainer (lib/trainers/invitationStageRule.ts).
--   training_provider.default_last_trainer_id  the default last trainer of every course that names none
--   trainer_invitation.invite_stage            default | star | ranked | last | manual (null = before this rule)
-- A new invitation status, 'closed': another trainer accepted the class first.
-- Idempotent. The app applies the same statements on first use (lib/trainers/courseLastTrainer.ts).
ALTER TABLE training_provider ADD COLUMN IF NOT EXISTS default_last_trainer_id UUID REFERENCES app_user(id) ON DELETE SET NULL;
ALTER TABLE trainer_invitation ADD COLUMN IF NOT EXISTS invite_stage TEXT;
