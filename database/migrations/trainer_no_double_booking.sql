-- A trainer teaches one class at a time (user rule, 2026-12-14).
--
-- A trainer may have at most one day class and one night class on the same day:
-- two classes clash when they have sessions on the same date whose times overlap
-- (09:15-18:00 and 19:00-22:00 do not; 09:15-18:00 and 14:00-17:00 do).
--
-- public.trainer_run_clashes(run, trainer id, trainer email) lists the trainer's
-- other classes that clash with `run`. "The trainer's classes" are the ones they are
-- assigned to on the TMS (course_run_trainer, assigned_trainer_*) or on TPGateway
-- (tpg_assigned_trainer_*), by id or email, that are not Cancelled, not deleted and
-- have a learner (public.course_run_has_learners, from confirmed_class_needs_learners.sql).
--
-- Used by:
--   - apply_course_default_trainer_to_run: the course's default trainer is not
--     assigned to a class that clashes with one they already teach; the class stays
--     Pending and the trainer invitation cycle finds another trainer;
--   - lib/trainers/trainerClashRule.ts: Assign Trainer (admin class page, external
--     assign-trainer, course default-trainer apply), trainer invitations (not sent to
--     a clashing trainer) and invitation accept refuse a clashing trainer.
--
-- 2026-12-14: Dr. Alfred Ang was the trainer of three Confirmed 09:15-18:00 classes
-- on 29 Dec 2026 (runs 1361865, 1362278, 1363053), two of them as the course's
-- default trainer.
--
-- Idempotent: CREATE OR REPLACE only.

CREATE OR REPLACE FUNCTION public.trainer_run_clashes(p_run uuid, p_trainer uuid, p_email text)
RETURNS TABLE (course_run_uuid uuid, course_run_id text, course_title text, session_date text,
               start_time text, end_time text)
    LANGUAGE sql STABLE AS $$
    WITH me AS (
        SELECT NULLIF(LOWER(BTRIM(COALESCE(p_email, ''))), '') AS email
    ),
    mine AS (
        SELECT s.start_date, s.start_time, s.end_time
          FROM public.course_session s
         WHERE s.course_run_id = p_run
           AND s.deleted = false
           AND s.start_date ~ '^\d{8}$'
           AND s.start_time ~ '^\d{2}:\d{2}' AND s.end_time ~ '^\d{2}:\d{2}'
    ),
    their_runs AS (
        SELECT cr.id, cr.course_run_id, cr.course_id
          FROM public.course_run cr, me
         WHERE cr.id <> p_run
           AND COALESCE(cr.is_deleted, false) = false
           AND COALESCE(cr.class_status::text, '') <> 'Cancelled'
           -- Only a class that really has learners counts (an empty class may never run).
           AND public.course_run_has_learners(cr.id, cr.course_run_id)
           AND (
                (p_trainer IS NOT NULL AND (cr.assigned_trainer_id = p_trainer OR cr.tpg_assigned_trainer_id = p_trainer))
             OR (me.email IS NOT NULL AND (LOWER(BTRIM(cr.assigned_trainer_email)) = me.email
                                        OR LOWER(BTRIM(cr.tpg_assigned_trainer_email)) = me.email))
             OR EXISTS (
                  SELECT 1 FROM public.course_run_trainer t
                   WHERE t.course_run_id = cr.id
                     AND ((p_trainer IS NOT NULL AND t.trainer_id = p_trainer)
                          OR (me.email IS NOT NULL AND LOWER(BTRIM(t.trainer_email)) = me.email)))
           )
    )
    -- One row per clashing class and date, with that class's hours on the day.
    SELECT tr.id, tr.course_run_id::text, c.title, s.start_date,
           MIN(LEFT(s.start_time, 5)), MAX(LEFT(s.end_time, 5))
      FROM their_runs tr
      JOIN public.course c ON c.id = tr.course_id
      JOIN public.course_session s ON s.course_run_id = tr.id AND s.deleted = false
     WHERE s.start_time ~ '^\d{2}:\d{2}' AND s.end_time ~ '^\d{2}:\d{2}'
       AND EXISTS (
             SELECT 1 FROM mine m
              WHERE m.start_date = s.start_date
                -- overlap of [start, end) times, compared as zero-padded HH:MM text
                AND LEFT(s.start_time, 5) < LEFT(m.end_time, 5)
                AND LEFT(m.start_time, 5) < LEFT(s.end_time, 5))
     GROUP BY tr.id, tr.course_run_id, c.title, s.start_date
$$;

COMMENT ON FUNCTION public.trainer_run_clashes(uuid, uuid, text) IS
    'The trainer''s other (not Cancelled, not deleted, with a learner) classes whose sessions overlap p_run''s sessions in date and time. A trainer teaches one class at a time (user rule 2026-12-14).';

-- Default trainer: unchanged except the clash check before assigning.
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

    -- A trainer teaches one class at a time: a default trainer who already teaches a
    -- class at the same time is not assigned; the class stays Pending for another.
    IF EXISTS (SELECT 1 FROM public.trainer_run_clashes(r.id, v_trainer_id, v_email)) THEN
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
