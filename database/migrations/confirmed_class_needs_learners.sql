-- A class is Confirmed only when it has learners (user rule, 2026-12-09).
--
-- 2026-12-09: trainer Dr. Alfred Ang saw three Confirmed classes for 9 Dec on his
-- dashboard; two of them (Agentic AI Applications with Claude Code, runs 1361798 and
-- 1361799) had nobody in them. The course's default trainer trigger
-- (add_course_default_trainer.sql) assigned the trainer and confirmed every new run
-- the moment it was created, and 2,389 upcoming runs were Confirmed with no learners.
--
-- The rule, enforced here so that every writer obeys it (SSG/TPG sync, WSQ schedule
-- sync, imports, admin screens, trainer invitations, the default trainer):
--   * A class that has not ended may be Confirmed only when it has a learner. A
--     write that sets Confirmed on an empty class stores Pending instead. On its
--     start date, an empty class is cancelled by the job auto_cancel_empty_classes.
--   * A learner is any of: an enrolment that is not Admin Removed / Withdrawn /
--     Cancelled, a learner marked present, an SSG enrolment record that is not
--     Cancelled / Withdrawn, a self-registration request (SWDA Enrolment QR form,
--     sign-in help form). The same sources as lib/class/emptyClassRule.ts.
--   * No learners, no trainer: the course's default trainer is assigned when the
--     first learner joins, not when the run is created (the trainer invitation job
--     already waits for a confirmed enrolment).
--   * When the first learner joins a Pending class that has a trainer, the class
--     becomes Confirmed; when the last learner leaves a class that has not ended
--     (withdrawn, removed, cancelled, deleted), it goes back to Pending.
--   * Daily/automatic jobs (SSG and WSQ schedule syncs, imports, the default
--     trainer, trainer invitations) all write through these triggers, so none of
--     them can confirm an empty class.
-- Cancelled and Unconfirmed are never changed here; ended classes are left alone.
-- TS side: lib/class/confirmedClassRule.ts. Idempotent.

-- ── Does the class have a learner? ──────────────────────────────────────────
-- p_code is the SSG course run id (course_run.course_run_id); passed in because the
-- BEFORE INSERT trigger runs before the course_run row exists.
CREATE OR REPLACE FUNCTION public.course_run_has_learners(p_run uuid, p_code text)
RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
DECLARE
    v boolean;
BEGIN
    IF p_run IS NULL THEN
        RETURN false;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.enrollment e
         WHERE e.course_run_id = p_run
           AND LOWER(COALESCE(e.enrolment_status, '')) NOT IN ('admin removed', 'withdrawn', 'cancelled')
    ) THEN
        RETURN true;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.course_attendance a
          JOIN public.course_session s ON s.id = a.session_id
         WHERE s.course_run_id = p_run AND a.is_present
    ) THEN
        RETURN true;
    END IF;

    IF NULLIF(BTRIM(COALESCE(p_code, '')), '') IS NOT NULL
       AND to_regclass('public.ssg_enrolment_record') IS NOT NULL THEN
        EXECUTE $q$SELECT EXISTS (SELECT 1 FROM public.ssg_enrolment_record s
                                   WHERE s.course_run_id = $1
                                     AND LOWER(COALESCE(s.status, '')) NOT IN ('cancelled', 'withdrawn'))$q$
           INTO v USING BTRIM(p_code);
        IF v THEN RETURN true; END IF;
    END IF;

    IF to_regclass('public.enrolment_detail_request') IS NOT NULL THEN
        EXECUTE $q$SELECT EXISTS (SELECT 1 FROM public.enrolment_detail_request r
                                   WHERE r.course_run_uuid = $1 AND r.status <> 'dismissed')$q$
           INTO v USING p_run;
        IF v THEN RETURN true; END IF;
    END IF;

    IF to_regclass('public.signin_help_request') IS NOT NULL THEN
        EXECUTE $q$SELECT EXISTS (SELECT 1 FROM public.signin_help_request h
                                   WHERE h.course_run_uuid = $1)$q$
           INTO v USING p_run;
        IF v THEN RETURN true; END IF;
    END IF;

    RETURN false;
END
$$;

COMMENT ON FUNCTION public.course_run_has_learners(uuid, text) IS
    'True when the class has a learner: enrolment (not removed/withdrawn/cancelled), present mark, SSG enrolment, or self-registration request. A class is Confirmed only when this holds.';

-- ── Guard: an empty class that has not ended is never stored as Confirmed ────
CREATE OR REPLACE FUNCTION public.course_run_confirm_needs_learners() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.class_status = 'Confirmed'
       AND COALESCE(NEW.end_date, NEW.start_date, (NOW() AT TIME ZONE 'Asia/Singapore')::date)
           >= (NOW() AT TIME ZONE 'Asia/Singapore')::date
       AND NOT public.course_run_has_learners(NEW.id, NEW.course_run_id)
    THEN
        NEW.class_status := 'Pending';
    END IF;
    RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trg_course_run_confirm_needs_learners ON public.course_run;
CREATE TRIGGER trg_course_run_confirm_needs_learners
    BEFORE INSERT OR UPDATE OF class_status ON public.course_run
    FOR EACH ROW
    EXECUTE FUNCTION public.course_run_confirm_needs_learners();

-- ── Default trainer, applied to one class ───────────────────────────────────
-- Assigns the course's default trainer to a class that has learners and no trainer,
-- and confirms it. Returns true when it assigned.
CREATE OR REPLACE FUNCTION public.apply_course_default_trainer_to_run(p_run uuid) RETURNS boolean
    LANGUAGE plpgsql AS $$
DECLARE
    r record;
    v_trainer_id uuid;
    v_name text;
    v_email text;
BEGIN
    SELECT cr.id, cr.course_id, cr.course_run_id, cr.class_status, cr.start_date, cr.end_date,
           cr.assigned_trainer_id, cr.tpg_assigned_trainer_id,
           cr.assigned_trainer_name, cr.tpg_assigned_trainer_name
      INTO r
      FROM public.course_run cr
     WHERE cr.id = p_run;

    IF r.id IS NULL
       OR r.assigned_trainer_id IS NOT NULL
       OR r.tpg_assigned_trainer_id IS NOT NULL
       OR NULLIF(BTRIM(COALESCE(r.assigned_trainer_name, '')), '') IS NOT NULL
       OR NULLIF(BTRIM(COALESCE(r.tpg_assigned_trainer_name, '')), '') IS NOT NULL
       OR r.class_status IN ('Cancelled', 'Unconfirmed')
       OR COALESCE(r.end_date, r.start_date, (NOW() AT TIME ZONE 'Asia/Singapore')::date)
          < (NOW() AT TIME ZONE 'Asia/Singapore')::date
       OR EXISTS (SELECT 1 FROM public.course_run_trainer t WHERE t.course_run_id = r.id)
       OR NOT public.course_run_has_learners(r.id, r.course_run_id)
    THEN
        RETURN false;
    END IF;

    SELECT u.id, u.full_name, u.email
      INTO v_trainer_id, v_name, v_email
      FROM public.course c
      JOIN public.app_user u ON u.id = c.default_trainer_id
     WHERE c.id = r.course_id;

    IF v_trainer_id IS NULL THEN
        RETURN false;
    END IF;

    INSERT INTO public.course_run_trainer (course_run_id, trainer_id, trainer_name, trainer_email)
    VALUES (r.id, v_trainer_id, v_name, v_email);

    -- The default trainer is pre-agreed: no invitation, the class is confirmed.
    UPDATE public.course_run
       SET assigned_trainer_id = v_trainer_id,
           assigned_trainer_name = v_name,
           assigned_trainer_email = v_email,
           class_status = CASE WHEN class_status = 'Pending' THEN 'Confirmed'::public.class_status ELSE class_status END,
           updated_at = NOW()
     WHERE id = r.id AND assigned_trainer_id IS NULL;

    RETURN true;
END
$$;

-- New runs: the default trainer only when the run already has learners (it rarely
-- does at creation; otherwise the first learner brings the trainer, below).
CREATE OR REPLACE FUNCTION public.apply_course_default_trainer() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    PERFORM public.apply_course_default_trainer_to_run(NEW.id);
    RETURN NULL;
END
$$;

-- ── Learners decide Confirmed, both ways ─────────────────────────────────────
-- The first learner confirms a Pending class with a trainer (and brings the course's
-- default trainer); when the last learner leaves (withdrawn, removed, cancelled,
-- deleted), a Confirmed class that has not ended goes back to Pending.
-- Never blocks the learner's write: a failure here is only a warning.
CREATE OR REPLACE FUNCTION public.course_run_confirm_on_learner() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    v_run uuid;
    v_key text;
    v_keys text[] := ARRAY[]::text[];
BEGIN
    -- enrollment.course_run_id is the class uuid; ssg_enrolment_record.course_run_id
    -- is the SSG run id. Compared as text so one body serves both tables.
    IF TG_OP <> 'DELETE' THEN
        v_keys := v_keys || NULLIF(BTRIM(COALESCE(NEW.course_run_id::text, '')), '');
    END IF;
    IF TG_OP <> 'INSERT' THEN
        v_keys := v_keys || NULLIF(BTRIM(COALESCE(OLD.course_run_id::text, '')), '');
    END IF;

    FOREACH v_key IN ARRAY v_keys LOOP
        CONTINUE WHEN v_key IS NULL;
        FOR v_run IN
            SELECT cr.id FROM public.course_run cr
             WHERE (TG_TABLE_NAME = 'enrollment' AND cr.id::text = v_key)
                OR (TG_TABLE_NAME <> 'enrollment' AND cr.course_run_id = v_key)
        LOOP
            BEGIN
                IF public.apply_course_default_trainer_to_run(v_run) THEN
                    CONTINUE;
                END IF;
                IF public.course_run_has_learners(v_run, (SELECT course_run_id FROM public.course_run WHERE id = v_run)) THEN
                    UPDATE public.course_run cr
                       SET class_status = 'Confirmed', updated_at = NOW()
                     WHERE cr.id = v_run
                       AND cr.class_status = 'Pending'
                       AND COALESCE(cr.end_date, cr.start_date, (NOW() AT TIME ZONE 'Asia/Singapore')::date)
                           >= (NOW() AT TIME ZONE 'Asia/Singapore')::date
                       AND (EXISTS (SELECT 1 FROM public.course_run_trainer t WHERE t.course_run_id = cr.id)
                            OR cr.assigned_trainer_id IS NOT NULL
                            OR NULLIF(BTRIM(COALESCE(cr.assigned_trainer_name, '')), '') IS NOT NULL
                            OR NULLIF(BTRIM(COALESCE(cr.tpg_assigned_trainer_name, '')), '') IS NOT NULL);
                ELSE
                    UPDATE public.course_run cr
                       SET class_status = 'Pending', updated_at = NOW()
                     WHERE cr.id = v_run
                       AND cr.class_status = 'Confirmed'
                       AND COALESCE(cr.end_date, cr.start_date, (NOW() AT TIME ZONE 'Asia/Singapore')::date)
                           >= (NOW() AT TIME ZONE 'Asia/Singapore')::date;
                END IF;
            EXCEPTION WHEN OTHERS THEN
                RAISE WARNING 'course_run_confirm_on_learner(%): %', v_run, SQLERRM;
            END;
        END LOOP;
    END LOOP;
    RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS trg_enrollment_confirm_class ON public.enrollment;
CREATE TRIGGER trg_enrollment_confirm_class
    AFTER INSERT OR DELETE OR UPDATE OF enrolment_status, course_run_id ON public.enrollment
    FOR EACH ROW
    EXECUTE FUNCTION public.course_run_confirm_on_learner();

DO $$
BEGIN
    IF to_regclass('public.ssg_enrolment_record') IS NOT NULL THEN
        EXECUTE 'DROP TRIGGER IF EXISTS trg_ssg_enrolment_confirm_class ON public.ssg_enrolment_record';
        EXECUTE 'CREATE TRIGGER trg_ssg_enrolment_confirm_class
                     AFTER INSERT OR DELETE OR UPDATE OF status, course_run_id ON public.ssg_enrolment_record
                     FOR EACH ROW EXECUTE FUNCTION public.course_run_confirm_on_learner()';
    END IF;
END
$$;

-- ── Bring today's data in line ──────────────────────────────────────────────
-- Empty classes that have not ended: Confirmed → Pending.
UPDATE public.course_run cr
   SET class_status = 'Pending', updated_at = NOW()
 WHERE cr.class_status = 'Confirmed'
   AND COALESCE(cr.is_deleted, false) = false
   AND COALESCE(cr.end_date, cr.start_date) >= (NOW() AT TIME ZONE 'Asia/Singapore')::date
   AND NOT public.course_run_has_learners(cr.id, cr.course_run_id);

-- Pending classes with a trainer and learners: → Confirmed.
UPDATE public.course_run cr
   SET class_status = 'Confirmed', updated_at = NOW()
 WHERE cr.class_status = 'Pending'
   AND COALESCE(cr.is_deleted, false) = false
   AND COALESCE(cr.end_date, cr.start_date) >= (NOW() AT TIME ZONE 'Asia/Singapore')::date
   AND (EXISTS (SELECT 1 FROM public.course_run_trainer t WHERE t.course_run_id = cr.id)
        OR cr.assigned_trainer_id IS NOT NULL
        OR NULLIF(BTRIM(COALESCE(cr.assigned_trainer_name, '')), '') IS NOT NULL
        OR NULLIF(BTRIM(COALESCE(cr.tpg_assigned_trainer_name, '')), '') IS NOT NULL)
   AND public.course_run_has_learners(cr.id, cr.course_run_id);
