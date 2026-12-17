/**
 * The Learner and Trainer Calendars' query (/api/calendar/my-events), as a pure SQL
 * builder (no DB import, so the shape can be unit-tested).
 *
 * WHY IT IS STAGED (2026-12-17). The calendar rule (lib/calendar/myCalendarRule.ts) is
 * costly per class: "has a learner enrolled on SSG", "really ran" (a present mark) and the
 * learner count are several sub-selects each. Written as one WHERE, Postgres turned the
 * rule's EXISTS into joins and started from the wrong end: it checked the rule for EVERY
 * course run in the system (6,500+) and only then kept the caller's own. The request took
 * 6 to 10 seconds on live for every user and every date range, even an account with no
 * classes.
 *
 * So the query narrows in stages, each a MATERIALIZED CTE (an optimisation fence: Postgres
 * must finish a stage before the next one reads it):
 *
 *   1. my_run_ids  the caller's own runs (ids only);
 *   2. candidates  of those, not deleted, Confirmed, with a session day in the window:
 *                  cheap column and index tests only;
 *   3. checked     the costly "class ran" rule, in the SELECT list, so it is evaluated once
 *                  per candidate and never pulled up into a join;
 *   4. my_runs     the survivors, with their trainer names and learner count.
 *
 * The rows returned are the same as before; only the order of work changed. Any new costly
 * per-class test belongs in stage 3 or 4, never in stage 2.
 *
 * Parameters: $1 window start, $2 window end (compact YYYYMMDD, inclusive), $3 user id.
 * The user id is compared as a uuid (never `col::text = $3`, which no index can serve), so
 * the caller must pass a well-formed uuid: isUuid() below.
 */
import { calendarClassRanSql, calendarLearnerCountSql, calendarTrainerNamesSql, myCalendarClassVisibleSql } from './myCalendarRule';
import { classMemberSql } from '../enrolment/classMembership';

export type MyCalendarRole = 'trainer' | 'learner';

/** True for a well-formed uuid: the only user id the query accepts. */
export const isUuid = (value: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

/**
 * The trainer's own runs, as a UNION of id sources rather than one big OR over
 * course_run: each branch is one of the ways a run can belong to a trainer, and UNION
 * (not UNION ALL) de-duplicates when several match the same run. The caller's email is
 * resolved once in the `me` CTE, so the email fallback is not a correlated subquery
 * (2026-09: that correlation cost 19 s per request).
 */
const TRAINER_RUN_IDS = `
  -- legacy scalars on course_run
  SELECT cr.id AS run_id FROM course_run cr
  WHERE cr.assigned_trainer_id = $3::uuid OR cr.tpg_assigned_trainer_id = $3::uuid
  UNION
  -- canonical many-to-many junction
  SELECT crt.course_run_id AS run_id FROM course_run_trainer crt WHERE crt.trainer_id = $3::uuid
  UNION
  -- per-session trainer override
  SELECT css.course_run_id AS run_id FROM course_session css
  WHERE css.deleted = false AND css.trainer_id = $3::uuid
  UNION
  -- Email fallback: assignment rows written before the trainer account /
  -- trainer_profile existed carry only the email: still their class.
  SELECT cr.id AS run_id FROM course_run cr, me
  WHERE me.email IS NOT NULL
    AND (LOWER(cr.assigned_trainer_email) = me.email OR LOWER(cr.tpg_assigned_trainer_email) = me.email)
  UNION
  SELECT crt2.course_run_id AS run_id FROM course_run_trainer crt2, me
  WHERE me.email IS NOT NULL AND LOWER(crt2.trainer_email) = me.email`;

/** The learner's own classes: the one "who is in this class" rule (classMemberSql). */
const LEARNER_RUN_IDS = `
  SELECT e.course_run_id AS run_id FROM enrollment e
  WHERE e.user_id = $3::uuid
    AND ${classMemberSql('e')}`;

export function myEventsSql(role: MyCalendarRole): string {
  return `
      WITH me AS MATERIALIZED (
        -- The caller's email, resolved ONCE. Unreferenced on the learner path, where
        -- enrolment is matched by user_id alone.
        SELECT LOWER(NULLIF(BTRIM(email), '')) AS email FROM app_user WHERE id = $3::uuid
      ),
      my_run_ids AS MATERIALIZED (
        ${role === 'trainer' ? TRAINER_RUN_IDS : LEARNER_RUN_IDS}
      ),
      candidates AS MATERIALIZED (
        -- Stage 2: cheap tests only. A deleted run never shows, whatever its stored
        -- status; the personal calendars show Confirmed classes only.
        SELECT cr.id
        FROM my_run_ids mri
        JOIN course_run cr ON cr.id = mri.run_id
        WHERE COALESCE(cr.is_deleted, false) = false
          AND ${myCalendarClassVisibleSql('cr.class_status')}
          AND EXISTS (
            SELECT 1 FROM course_session win
            WHERE win.course_run_id = cr.id
              AND win.deleted = false
              AND win.start_date >= $1 AND win.start_date <= $2
          )
      ),
      checked AS MATERIALIZED (
        -- Stage 3: a past class shows only when it really ran (a learner and attendance
        -- taken: calendarClassRanSql). In the SELECT list on purpose: see the header.
        SELECT cr.id, ${calendarClassRanSql('cr')} AS ran
        FROM candidates cd
        JOIN course_run cr ON cr.id = cd.id
      ),
      my_runs AS MATERIALIZED (
        SELECT cr.id, cr.course_run_id, cr.class_status, c.title AS course_title, c.course_code,
               COALESCE(NULLIF(BTRIM(cr.class_type), ''), 'Physical') AS class_type,
               cr.virtual_meeting_link,
               ${calendarTrainerNamesSql('cr')} AS trainer_names,
               ${calendarLearnerCountSql('cr')} AS learner_count,
               cr.venue_block, cr.venue_street, cr.venue_building, cr.venue_floor,
               cr.venue_unit, cr.venue_postal_code
        FROM checked ck
        JOIN course_run cr ON cr.id = ck.id
        JOIN course c ON c.id = cr.course_id
        WHERE ck.ran
      ),
      day_agg AS (
        -- Every session day of those classes, not only the window's, so "Day k/n" counts
        -- the whole class.
        SELECT
          cs.course_run_id,
          cs.start_date AS session_date,
          MIN(cs.start_time) AS earliest_start,
          MAX(cs.end_time)   AS latest_end,
          COUNT(*)           AS session_count,
          ARRAY_REMOVE(ARRAY_AGG(DISTINCT NULLIF(BTRIM(cs.mode_of_training), '')), NULL) AS modes
        FROM course_session cs
        JOIN my_runs mr ON mr.id = cs.course_run_id
        WHERE cs.deleted = false
          AND cs.start_date IS NOT NULL
          AND cs.start_date <> ''
        GROUP BY cs.course_run_id, cs.start_date
      ),
      ranked AS (
        SELECT
          da.*,
          DENSE_RANK() OVER (PARTITION BY da.course_run_id ORDER BY da.session_date) AS day_number,
          COUNT(*)     OVER (PARTITION BY da.course_run_id)                          AS total_days
        FROM day_agg da
      )
      SELECT
        mr.id AS course_run_uuid,
        mr.course_run_id,
        mr.course_title,
        mr.course_code,
        mr.class_status,
        mr.class_type,
        mr.virtual_meeting_link,
        mr.trainer_names,
        mr.learner_count,
        mr.venue_block, mr.venue_street, mr.venue_building, mr.venue_floor,
        mr.venue_unit, mr.venue_postal_code,
        r.modes,
        r.session_date,
        r.earliest_start AS start_time,
        r.latest_end AS end_time,
        r.day_number,
        r.total_days,
        r.session_count
      FROM ranked r
      JOIN my_runs mr ON mr.id = r.course_run_id
      WHERE r.session_date >= $1 AND r.session_date <= $2
      ORDER BY r.session_date ASC, r.earliest_start ASC, mr.course_run_id ASC
      `;
}
