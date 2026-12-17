-- A class is Confirmed only with at least one enrolled learner AND one confirmed trainer
-- (user rule, 2026-12-17: "The class is only confirmed if at least one enrolled learner and
-- one confirmed trainer").
--
-- Builds on confirmed_class_needs_learners.sql (2026-12-09), which made Confirmed need a
-- learner but let a class with learners and no trainer stay Confirmed: on 2026-12-17, 26
-- classes that had not ended were Confirmed with learners and no trainer on the TMS or
-- TPGateway (among them 1363093, 1361620, 1361275), so they showed as confirmed while the
-- trainer invitations were still going out.
--
-- The rule, for a class that has not ended (Cancelled and Unconfirmed are never changed,
-- ended classes are left alone):
--   * Confirmed needs a learner (public.course_run_has_learners) and a trainer
--     (public.course_run_has_trainer: course_run_trainer, assigned_trainer_*, or the
--     TPGateway trainer tpg_assigned_trainer_*, the same as the Admin Calendar).
--     A write that sets Confirmed without both stores Pending.
--   * Both ways, whoever writes: the first learner or the first trainer (accepted invitation,
--     staff assignment, the course's default trainer) confirms a Pending class that has the
--     other; when the last learner or the last trainer leaves, it goes back to Pending.
-- TS side: lib/class/confirmedClassRule.ts (deriveClassStatus, runHasTrainerSql).
-- Needs confirmed_class_needs_learners.sql first. Idempotent.

-- ── Does the class have a trainer? ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.course_run_has_trainer(p_run uuid)
RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT EXISTS (SELECT 1 FROM public.course_run_trainer t WHERE t.course_run_id = p_run)
        OR EXISTS (
            SELECT 1 FROM public.course_run cr
             WHERE cr.id = p_run
               AND (cr.assigned_trainer_id IS NOT NULL
                    OR NULLIF(BTRIM(COALESCE(cr.assigned_trainer_name, '')), '') IS NOT NULL
                    OR cr.tpg_assigned_trainer_id IS NOT NULL
                    OR NULLIF(BTRIM(COALESCE(cr.tpg_assigned_trainer_name, '')), '') IS NOT NULL)
        )
$$;

COMMENT ON FUNCTION public.course_run_has_trainer(uuid) IS
    'True when the class has a trainer on the TMS (course_run_trainer, assigned_trainer_*) or TPGateway (tpg_assigned_trainer_*). A class is Confirmed only with a trainer and a learner.';

-- ── Guard on course_run: Confirmed needs a learner and a trainer ─────────────
-- Replaces the 2026-12-09 body. Fires on the status and on the trainer columns, so a
-- trainer written on the class row confirms a Pending class that has learners, and
-- clearing it puts the class back to Pending.
CREATE OR REPLACE FUNCTION public.course_run_confirm_needs_learners() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    v_today date := (NOW() AT TIME ZONE 'Asia/Singapore')::date;
    v_trainer boolean;
BEGIN
    IF NEW.class_status::text NOT IN ('Confirmed', 'Pending')
       OR COALESCE(NEW.end_date, NEW.start_date, v_today) < v_today THEN
        RETURN NEW;
    END IF;

    v_trainer := EXISTS (SELECT 1 FROM public.course_run_trainer t WHERE t.course_run_id = NEW.id)
        OR NEW.assigned_trainer_id IS NOT NULL
        OR NULLIF(BTRIM(COALESCE(NEW.assigned_trainer_name, '')), '') IS NOT NULL
        OR NEW.tpg_assigned_trainer_id IS NOT NULL
        OR NULLIF(BTRIM(COALESCE(NEW.tpg_assigned_trainer_name, '')), '') IS NOT NULL;

    IF NEW.class_status::text = 'Confirmed' THEN
        IF NOT v_trainer OR NOT public.course_run_has_learners(NEW.id, NEW.course_run_id) THEN
            NEW.class_status := 'Pending';
        END IF;
    ELSIF TG_OP = 'UPDATE' AND OLD.class_status::text = 'Pending' AND v_trainer
          AND public.course_run_has_learners(NEW.id, NEW.course_run_id) THEN
        -- A trainer was written on a Pending class that has learners (a write that sets
        -- Pending on a Confirmed class is left as written: OLD was not Pending).
        NEW.class_status := 'Confirmed';
    END IF;
    RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trg_course_run_confirm_needs_learners ON public.course_run;
CREATE TRIGGER trg_course_run_confirm_needs_learners
    BEFORE INSERT OR UPDATE OF class_status, assigned_trainer_id, assigned_trainer_name,
                               tpg_assigned_trainer_id, tpg_assigned_trainer_name
    ON public.course_run
    FOR EACH ROW
    EXECUTE FUNCTION public.course_run_confirm_needs_learners();

-- ── Put one class's status in line with its learners and trainers ────────────
CREATE OR REPLACE FUNCTION public.course_run_sync_confirmed(p_run uuid) RETURNS void
    LANGUAGE plpgsql AS $$
DECLARE
    v_today date := (NOW() AT TIME ZONE 'Asia/Singapore')::date;
    r record;
    v_ok boolean;
BEGIN
    SELECT cr.id, cr.course_run_id, cr.class_status::text AS status, cr.start_date, cr.end_date
      INTO r FROM public.course_run cr WHERE cr.id = p_run;
    IF r.id IS NULL OR r.status NOT IN ('Confirmed', 'Pending')
       OR COALESCE(r.end_date, r.start_date, v_today) < v_today THEN
        RETURN;
    END IF;
    v_ok := public.course_run_has_trainer(r.id) AND public.course_run_has_learners(r.id, r.course_run_id);
    IF v_ok AND r.status = 'Pending' THEN
        UPDATE public.course_run SET class_status = 'Confirmed', updated_at = NOW() WHERE id = r.id;
    ELSIF NOT v_ok AND r.status = 'Confirmed' THEN
        UPDATE public.course_run SET class_status = 'Pending', updated_at = NOW() WHERE id = r.id;
    END IF;
END
$$;

-- ── Learner triggers: same as 2026-12-09, now both ways through the sync ─────
CREATE OR REPLACE FUNCTION public.course_run_confirm_on_learner() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    v_run uuid;
    v_key text;
    v_keys text[] := ARRAY[]::text[];
BEGIN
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
                PERFORM public.course_run_sync_confirmed(v_run);
            EXCEPTION WHEN OTHERS THEN
                RAISE WARNING 'course_run_confirm_on_learner(%): %', v_run, SQLERRM;
            END;
        END LOOP;
    END LOOP;
    RETURN NULL;
END
$$;

-- ── Trainer trigger: a trainer joining or leaving the class ─────────────────
-- Never blocks the trainer's write: a failure here is only a warning.
CREATE OR REPLACE FUNCTION public.course_run_confirm_on_trainer() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    v_run uuid;
    v_runs uuid[] := ARRAY[]::uuid[];
BEGIN
    IF TG_OP <> 'DELETE' THEN v_runs := v_runs || NEW.course_run_id; END IF;
    IF TG_OP <> 'INSERT' THEN v_runs := v_runs || OLD.course_run_id; END IF;
    FOREACH v_run IN ARRAY v_runs LOOP
        CONTINUE WHEN v_run IS NULL;
        BEGIN
            PERFORM public.course_run_sync_confirmed(v_run);
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'course_run_confirm_on_trainer(%): %', v_run, SQLERRM;
        END;
    END LOOP;
    RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS trg_course_run_trainer_confirm_class ON public.course_run_trainer;
CREATE TRIGGER trg_course_run_trainer_confirm_class
    AFTER INSERT OR DELETE OR UPDATE OF course_run_id ON public.course_run_trainer
    FOR EACH ROW
    EXECUTE FUNCTION public.course_run_confirm_on_trainer();

-- ── Bring today's data in line ──────────────────────────────────────────────
-- Confirmed classes that have not ended but have no trainer: → Pending.
UPDATE public.course_run cr
   SET class_status = 'Pending', updated_at = NOW()
 WHERE cr.class_status = 'Confirmed'
   AND COALESCE(cr.is_deleted, false) = false
   AND COALESCE(cr.end_date, cr.start_date) >= (NOW() AT TIME ZONE 'Asia/Singapore')::date
   AND NOT public.course_run_has_trainer(cr.id);

-- Pending classes with a trainer and learners: → Confirmed (as on 2026-12-09).
UPDATE public.course_run cr
   SET class_status = 'Confirmed', updated_at = NOW()
 WHERE cr.class_status = 'Pending'
   AND COALESCE(cr.is_deleted, false) = false
   AND COALESCE(cr.end_date, cr.start_date) >= (NOW() AT TIME ZONE 'Asia/Singapore')::date
   AND public.course_run_has_trainer(cr.id)
   AND public.course_run_has_learners(cr.id, cr.course_run_id);
