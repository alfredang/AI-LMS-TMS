import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { calendarClassRanSql, myCalendarClassVisibleSql, calendarLearnerCountSql, calendarTrainerNamesSql } from '../../../lib/calendar/myCalendarRule';
import { classMemberSql } from '../../../lib/enrolment/classMembership';
import { ensureClassMembershipTables } from '../../../lib/enrolment/classMembershipTables';
import { formatClassVenue, getTenantDefaultClassVenue } from '../../../lib/class/classVenue';
import { getModeLabel } from '../../../lib/ssg/sessionEditHelpers';

/**
 * GET /api/calendar/my-events?role=trainer|learner&start=YYYY-MM-DD&end=YYYY-MM-DD
 *
 * Session-day events for the AUTHENTICATED user's own classes (My Calendar).
 * One event per (course run, day with >=1 session), like the admin calendar,
 * but scoped to the caller:
 *   - trainer: runs assigned via course_run_trainer, the legacy scalars, or a
 *     per-session trainer override
 *   - learner: runs the user is a member of (classMemberSql, the one
 *     "who is in this class" rule)
 *
 * Both roles follow lib/calendar/myCalendarRule.ts: Confirmed classes only, past,
 * current and upcoming; a past class only when it really ran (calendarClassRanSql). Each event carries the venue, Google Meet link and mode of
 * training as well as the course run ID, title and code.
 */

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
// course_session.start_date is compact YYYYMMDD text
const isoToCompact = (iso: string): string => iso.replace(/-/g, '');
const compactToIso = (compact: string): string =>
  compact && compact.length === 8 ? `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}` : compact || '';

/**
 * The caller's own runs, as a UNION of id sources rather than one big OR over
 * course_run.
 *
 * The previous form OR-ed five conditions in a single WHERE, the last of which
 * (the email fallback) correlated app_user against `cr.assigned_trainer_email`.
 * Postgres could not hoist that subquery out of the OR, so it re-scanned all
 * ~9.3k app_user rows ONCE PER course_run — 8k+ loops, ~1.8M buffer hits, and a
 * measured 19s per request on production data. Resolving the caller's email a
 * single time in the `me` CTE removes the correlation entirely: each branch of
 * the UNION is an independent indexable lookup, and the same result set comes
 * back in ~50ms.
 *
 * Each branch is one of the ways a run can belong to a trainer; UNION (not
 * UNION ALL) de-duplicates when several branches match the same run.
 */
const TRAINER_RUN_IDS = `
  -- legacy scalars on course_run
  SELECT cr.id AS run_id FROM course_run cr
  WHERE cr.assigned_trainer_id::text = $3 OR cr.tpg_assigned_trainer_id::text = $3
  UNION
  -- canonical many-to-many junction
  SELECT crt.course_run_id AS run_id FROM course_run_trainer crt WHERE crt.trainer_id::text = $3
  UNION
  -- per-session trainer override
  SELECT css.course_run_id AS run_id FROM course_session css
  WHERE css.deleted = false AND css.trainer_id::text = $3
  UNION
  -- Email fallback: assignment rows written before the trainer account /
  -- trainer_profile existed carry only the email — still their class.
  SELECT cr.id AS run_id FROM course_run cr, me
  WHERE me.email IS NOT NULL
    AND (LOWER(cr.assigned_trainer_email) = me.email OR LOWER(cr.tpg_assigned_trainer_email) = me.email)
  UNION
  SELECT crt2.course_run_id AS run_id FROM course_run_trainer crt2, me
  WHERE me.email IS NOT NULL AND LOWER(crt2.trainer_email) = me.email`;

const LEARNER_RUN_IDS = `
  SELECT e.course_run_id AS run_id FROM enrollment e
  WHERE e.user_id::text = $3
    AND ${classMemberSql('e')}`;

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const { start, end, role } = req.query;
  if (typeof start !== 'string' || !isoDateRegex.test(start)) {
    return res.status(400).json({ success: false, error: 'start must be YYYY-MM-DD' });
  }
  if (typeof end !== 'string' || !isoDateRegex.test(end)) {
    return res.status(400).json({ success: false, error: 'end must be YYYY-MM-DD' });
  }
  if (role !== 'trainer' && role !== 'learner') {
    return res.status(400).json({ success: false, error: "role must be 'trainer' or 'learner'" });
  }

  const authUser = (req as AuthedApiRequest).authUser;
  // Service callers (x-api-key) must say whose calendar they want; users get their own.
  const userId = authUser?.isService ? String(req.query.userId || '') : String(authUser?.id || '');
  if (!userId) {
    return res.status(400).json({ success: false, error: 'userId is required for service callers' });
  }

  try {
    await ensureClassMembershipTables(); // classMemberSql: the learner's classes and the learner count
    const result = await pool.query(
      `
      WITH me AS (
        -- The caller's email, resolved ONCE so the trainer email fallback below
        -- is not a correlated subquery. Unreferenced on the learner path, where
        -- enrolment is matched by user_id alone.
        SELECT LOWER(NULLIF(BTRIM(email), '')) AS email FROM app_user WHERE id::text = $3
      ),
      my_run_ids AS (
        ${role === 'trainer' ? TRAINER_RUN_IDS : LEARNER_RUN_IDS}
      ),
      my_runs AS (
        SELECT cr.id, cr.course_run_id, cr.class_status, c.title AS course_title, c.course_code,
               COALESCE(NULLIF(BTRIM(cr.class_type), ''), 'Physical') AS class_type,
               cr.virtual_meeting_link,
               ${calendarTrainerNamesSql('cr')} AS trainer_names,
               ${calendarLearnerCountSql('cr')} AS learner_count,
               cr.venue_block, cr.venue_street, cr.venue_building, cr.venue_floor,
               cr.venue_unit, cr.venue_postal_code
        FROM course_run cr
        JOIN my_run_ids mri ON mri.run_id = cr.id
        JOIN course c ON c.id = cr.course_id
        -- A deleted run never shows, whatever its stored status; a past class shows only
        -- when it really ran (a learner and attendance taken: calendarClassRanSql).
        WHERE COALESCE(cr.is_deleted, false) = false
          AND ${calendarClassRanSql('cr')}
      ),
      day_agg AS (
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
        AND ${myCalendarClassVisibleSql('mr.class_status')}
      ORDER BY r.session_date ASC, r.earliest_start ASC, mr.course_run_id ASC
      `,
      [isoToCompact(start), isoToCompact(end), userId]
    );

    const tenantVenue = result.rows.length > 0 ? await getTenantDefaultClassVenue() : '';
    const events = result.rows.map((row: any) => ({
      courseRunUuid: row.course_run_uuid,
      courseRunId: row.course_run_id,
      courseCode: row.course_code,
      courseTitle: row.course_title,
      classStatus: row.class_status,
      date: compactToIso(row.session_date),
      startTime: row.start_time || '',
      endTime: row.end_time || '',
      dayNumber: Number(row.day_number),
      totalDays: Number(row.total_days),
      sessionCount: Number(row.session_count),
      classType: row.class_type,
      modesOfTraining: (row.modes || []).map((m: string) => getModeLabel(m).replace(/^\d+\s*-\s*/, '')),
      // A Virtual class has no venue; Physical and Hybrid show the run's venue
      // (the tenant's default class venue when the run is at its own premises).
      venue: /virtual/i.test(row.class_type) ? 'Online' : (formatClassVenue(row, tenantVenue) || null),
      virtualMeetingLink: row.virtual_meeting_link || null,
      trainerNames: row.trainer_names || '',
      learnerCount: Number(row.learner_count) || 0,
    }));

    return res.status(200).json({ success: true, data: { events } });
  } catch (error) {
    console.error('[my-events] Database error:', error);
    return res.status(500).json({ success: false, error: 'Failed to fetch calendar events' });
  }
}

export default withAuth(handler);
