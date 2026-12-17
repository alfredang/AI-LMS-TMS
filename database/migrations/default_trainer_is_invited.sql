-- The default trainer is invited, never assigned without asking (user rule, 2026-12-17):
--
--   "Treat the default trainer as the star of the star, the system still needs to send the
--    invitation to the default trainer to accept or decline the invitation."
--   "If the default trainer did not accept within a week, then send the invitation to the
--    next trainer."
--
-- Until now public.apply_course_default_trainer_to_run() put the course's default trainer on a
-- class with its first learner and confirmed it. It now assigns nobody: the default trainer is
-- rank 1 of the course's approved trainers (lib/trainers/approvedTrainerRankRule.ts) and gets
-- the first invitation of the Trainer Assignment Subflow, to accept or decline like any other
-- trainer. The function keeps its name and signature, so the learner triggers that call it
-- (confirmed_class_needs_learners.sql, confirmed_class_needs_trainer.sql) are unchanged: they
-- get false and go on to public.course_run_sync_confirmed().
--
-- Changes no class: a default trainer already on a class stays on it. Idempotent.
-- lib/trainers/courseDefaultTrainer.ts applies this file when the comment below is missing.

CREATE OR REPLACE FUNCTION public.apply_course_default_trainer_to_run(p_run uuid) RETURNS boolean
    LANGUAGE plpgsql AS $$
BEGIN
    -- Nobody is assigned here: the default trainer is invited first (rank 1).
    RETURN false;
END
$$;

COMMENT ON FUNCTION public.apply_course_default_trainer_to_run(uuid) IS
    'default-trainer-invited: assigns nobody. The course default trainer is invited first by the Trainer Assignment Subflow and accepts or declines (user rule 2026-12-17).';
