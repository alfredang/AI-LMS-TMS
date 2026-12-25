import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { adminCalendarRuns } from '../../../lib/calendar/adminCalendarSync';
import { ADMIN_CALENDAR_GAP_HELP, ADMIN_CALENDAR_GAP_LABEL, adminCalendarState } from '../../../lib/calendar/adminCalendarStateRule';
import { canCancelUpcoming } from '../../../lib/enrolment/upcomingCancelRule';

/**
 * GET /api/admin/upcoming-enrolment?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
 * GET /api/admin/upcoming-enrolment?search=...
 *
 * Active enrolments from the LOCAL enrollment table (not SSG live) whose class starts in the date
 * range (default today to today + 21 days, the same range as Upcoming Classes). With `search`, the
 * date range is not used: every enrolment of a class starting today or later is searched by name,
 * email, NRIC, enrolment ID, course or course run ID.
 *
 * Each row says whether its class is on the TMS Admin Calendar (`on_admin_calendar`, and why not:
 * lib/calendar/adminCalendarStateRule.ts; Google Calendar is not read) and whether it can be
 * cancelled here (`can_cancel`: only a class that has not started, lib/enrolment/upcomingCancelRule.ts).
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const { startDate, endDate } = req.query;
  const search = String(req.query.search || '').trim().slice(0, 100);
  const start = startDate
    ? (startDate as string)
    : new Intl.DateTimeFormat('en-CA', {
        year: 'numeric', month: '2-digit', day: '2-digit',
        timeZone: 'Asia/Singapore',
      }).format(new Date());
  const end = endDate
    ? (endDate as string)
    : new Intl.DateTimeFormat('en-CA', {
        year: 'numeric', month: '2-digit', day: '2-digit',
        timeZone: 'Asia/Singapore',
      }).format(new Date(Date.now() + 21 * 24 * 60 * 60 * 1000));

  try {
    // 1. Fetch enrolments from local DB
    const enrolmentsResult = await pool.query(
      `SELECT
        e.id,
        e.enrolment_id,
        e.enrolment_date,
        e.enrolment_status,
        e.nric,
        COALESCE(au.email, e.email) AS email,
        COALESCE(au.full_name, e.nric) AS learner_name,
        lp.dob AS date_of_birth,
        c.title AS course_title,
        c.course_code,
        cr.course_run_id,
        cr.start_date,
        TO_CHAR(cr.start_date, 'YYYY-MM-DD') AS start_ymd,
        TO_CHAR((NOW() AT TIME ZONE 'Asia/Singapore')::date, 'YYYY-MM-DD') AS today_ymd,
        cr.id AS course_run_uuid,
        cr.class_status,
        e.calendar_added,
        e.personal_invoice_number AS invoice_id,
        e.grant_id,
        e.grant_amount,
        e.course_sponsorship,
        e.payment_status,
        COALESCE(c.course_fee::text, c.course_fees_exclude_gst) AS fee,
        CASE WHEN NULLIF(c.course_fees_include_gst, '') IS NOT NULL AND NULLIF(c.course_fees_exclude_gst, '') IS NOT NULL
             THEN (CAST(c.course_fees_include_gst AS numeric) - CAST(c.course_fees_exclude_gst AS numeric))::text
             ELSE NULL END AS gst,
        (SELECT da.skillsfuture_subsidy::text FROM public.da_application da WHERE LOWER(da.trainee_id) = LOWER(e.nric) AND da.course_run_id = cr.course_run_id LIMIT 1) AS sf_subsidy,
        (SELECT da.skillsfuture_credit::text FROM public.da_application da WHERE LOWER(da.trainee_id) = LOWER(e.nric) AND da.course_run_id = cr.course_run_id LIMIT 1) AS sf_credit,
        (SELECT da.payable_fee::text FROM public.da_application da WHERE LOWER(da.trainee_id) = LOWER(e.nric) AND da.course_run_id = cr.course_run_id LIMIT 1) AS payable,
        (SELECT da.skillsfuture_credit_claim_id FROM public.da_application da WHERE LOWER(da.trainee_id) = LOWER(e.nric) AND da.course_run_id = cr.course_run_id LIMIT 1) AS sf_claim_id
      FROM public.enrollment AS e
      INNER JOIN public.course_run AS cr ON e.course_run_id = cr.id
      INNER JOIN public.course AS c ON cr.course_id = c.id
      LEFT JOIN public.app_user AS au ON e.user_id = au.id
      LEFT JOIN public.learner_profile AS lp ON e.user_id = lp.user_id
      WHERE
        LOWER(COALESCE(e.enrolment_status, '')) NOT IN ('admin removed', 'cancelled', 'withdrawn')
        AND (cr.class_status IS NULL OR cr.class_status <> 'Cancelled')
        AND ${search
          ? `cr.start_date::date >= (NOW() AT TIME ZONE 'Asia/Singapore')::date
        AND (STRPOS(LOWER(COALESCE(au.full_name, '')), LOWER($1)) > 0 OR STRPOS(LOWER(COALESCE(au.email, '')), LOWER($1)) > 0
          OR STRPOS(LOWER(COALESCE(e.email, '')), LOWER($1)) > 0 OR STRPOS(LOWER(COALESCE(e.nric, '')), LOWER($1)) > 0
          OR STRPOS(LOWER(COALESCE(lp.nric, '')), LOWER($1)) > 0 OR STRPOS(LOWER(COALESCE(e.enrolment_id, '')), LOWER($1)) > 0
          OR STRPOS(LOWER(c.title), LOWER($1)) > 0 OR STRPOS(LOWER(COALESCE(c.course_code, '')), LOWER($1)) > 0
          OR STRPOS(LOWER(COALESCE(c.new_course_code, '')), LOWER($1)) > 0 OR STRPOS(LOWER(COALESCE(cr.course_run_id::text, '')), LOWER($1)) > 0)`
          : 'cr.start_date BETWEEN $1 AND $2'}
      ORDER BY cr.start_date ASC, e.created_at DESC
      ${search ? 'LIMIT 500' : ''}`,
      search ? [search] : [start, end]
    );

    const enrolments = enrolmentsResult.rows;

    // 2. The class on the TMS Admin Calendar
    const runs = await adminCalendarRuns(enrolments.map((e) => e.course_run_uuid));
    const data = enrolments.map(({ start_ymd, today_ymd, ...e }) => {
      const run = runs.get(String(e.course_run_uuid));
      const state = adminCalendarState({
        shown: run?.shown === true,
        removed: !run,
        courseCode: run?.courseCode || e.course_code,
        enrolled: !!String(e.enrolment_id || '').trim(),
      });
      return {
        ...e,
        on_admin_calendar: state.onCalendar,
        calendar_reason: state.gap ? ADMIN_CALENDAR_GAP_LABEL[state.gap] : null,
        calendar_help: state.gap ? ADMIN_CALENDAR_GAP_HELP[state.gap] : null,
        can_cancel: canCancelUpcoming({ startDate: start_ymd, today: today_ymd, status: e.enrolment_status }),
      };
    });

    return res.status(200).json({
      success: true,
      data,
      search,
      start,
      end,
    });
  } catch (error) {
    console.error('❌ Error in upcoming-enrolment API:', error);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
