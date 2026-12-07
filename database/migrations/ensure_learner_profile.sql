-- Every learner has a learner_profile row.
-- Learner screens have joined learner_profile, and an account without one saw an empty
-- Lesson and no quizzes. Trainers attending a class as learners (dual role), self-
-- registered and OTP-created accounts often had none: run 1522083, 2026-12-05, 8 of 12
-- learners saw no lessons or quizzes. These triggers create the (empty) profile the
-- moment an account is enrolled in a class or given the Learner role, from any code
-- path, and the backfill closes the existing gap. Not tenant-gated: it is a data
-- invariant, not a tenant preference. Learner queries must still not INNER JOIN
-- learner_profile (use classMemberSql()); this is the safety net.
-- Idempotent.

CREATE OR REPLACE FUNCTION public.ensure_learner_profile() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.user_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.learner_profile WHERE user_id = NEW.user_id) THEN
        INSERT INTO public.learner_profile (user_id)
        VALUES (NEW.user_id)
        ON CONFLICT (user_id) DO NOTHING;
    END IF;
    RETURN NULL;
END
$$;

-- The app's own learner_profile inserts must behave as if the automatic empty row
-- were not there: many paths grant Learner / enrol first and then insert the profile
-- with NRIC, phone, DOB — some with a plain INSERT (would hit a duplicate key), some
-- with ON CONFLICT DO NOTHING (would silently drop the NRIC). So an insert that finds
-- only an EMPTY profile (every column but user_id null or '') removes it first and
-- goes ahead. A profile holding any data is never touched; conflicts with it behave
-- exactly as before.
CREATE OR REPLACE FUNCTION public.replace_empty_learner_profile() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM public.learner_profile lp
    WHERE lp.user_id = NEW.user_id
      AND NOT EXISTS (
          SELECT 1 FROM jsonb_each_text(to_jsonb(lp) - 'user_id') kv
          WHERE COALESCE(kv.value, '') <> ''
      );
    RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trg_learner_profile_replace_empty ON public.learner_profile;
CREATE TRIGGER trg_learner_profile_replace_empty
    BEFORE INSERT ON public.learner_profile
    FOR EACH ROW
    EXECUTE FUNCTION public.replace_empty_learner_profile();

-- Enrolled in a class (or the enrolment re-pointed to another account).
DROP TRIGGER IF EXISTS trg_enrollment_ensure_learner_profile ON public.enrollment;
CREATE TRIGGER trg_enrollment_ensure_learner_profile
    AFTER INSERT OR UPDATE OF user_id ON public.enrollment
    FOR EACH ROW
    EXECUTE FUNCTION public.ensure_learner_profile();

-- Given the Learner role (including the automatic grant to trainers).
DROP TRIGGER IF EXISTS trg_learner_role_ensure_learner_profile ON public.user_role_map;
CREATE TRIGGER trg_learner_role_ensure_learner_profile
    AFTER INSERT ON public.user_role_map
    FOR EACH ROW WHEN (NEW.role = 'Learner')
    EXECUTE FUNCTION public.ensure_learner_profile();

-- Backfill: every enrolled account and every Learner without a profile.
INSERT INTO public.learner_profile (user_id)
SELECT DISTINCT u.user_id
FROM (
    SELECT e.user_id FROM public.enrollment e WHERE e.user_id IS NOT NULL
    UNION
    SELECT r.user_id FROM public.user_role_map r WHERE r.role = 'Learner'
) u
JOIN public.app_user a ON a.id = u.user_id
ON CONFLICT (user_id) DO NOTHING;
