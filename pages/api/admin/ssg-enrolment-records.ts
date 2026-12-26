import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { adminCalendarRuns } from '../../../lib/calendar/adminCalendarSync';
import { loadEnrolmentRecords, ticksOf } from '../../../lib/enrolment/enrolmentTicks';
import { ADMIN_CALENDAR_GAP_HELP, ADMIN_CALENDAR_GAP_LABEL, adminCalendarState } from '../../../lib/calendar/adminCalendarStateRule';

/**
 * GET /api/admin/ssg-enrolment-records?limit=500&search=...
 *
 * Returns rows from ssg_enrolment_record (populated by sync-ssg-enrolments).
 * Filters to enrolments synced in the last 7 days; sorted newest first. Each row says whether its class
 * is on the TMS Admin Calendar, and carries the TMS enrolment (`enrollment_row_id`) the row actions use.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const limit = Math.min(parseInt(req.query.limit as string, 10) || 100, 500);
  const search = (req.query.search as string || '').trim();

  try {
    const conditions: string[] = [
      `(r.enrolment_date IS NULL OR r.enrolment_date >= CURRENT_DATE - INTERVAL '7 days')`,
      `LOWER(COALESCE(r.status, '')) NOT IN ('admin removed', 'cancelled', 'withdrawn')`,
    ];
    const params: any[] = [];
    let paramIdx = 1;

    if (search) {
      conditions.push(`(
        COALESCE(r.learner_name, '') ILIKE $${paramIdx}
        OR COALESCE(r.learner_nric, '') ILIKE $${paramIdx}
        OR COALESCE(r.learner_email, '') ILIKE $${paramIdx}
        OR r.enrolment_reference ILIKE $${paramIdx}
        OR COALESCE(r.course_title, '') ILIKE $${paramIdx}
        OR COALESCE(r.course_ref_code, '') ILIKE $${paramIdx}
        OR COALESCE(r.course_run_id, '') ILIKE $${paramIdx}
      )`);
      params.push(`%${search}%`);
      paramIdx++;
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const dataRes = await pool.query(
      `SELECT
        r.id,
        r.enrolment_reference,
        r.enrolment_date,
        r.learner_name,
        r.learner_nric,
        r.learner_email,
        r.course_title,
        r.course_ref_code,
        r.course_run_id,
        r.start_date,
        r.status
      FROM public.ssg_enrolment_record AS r
      ${whereClause}
      ORDER BY r.enrolment_date DESC NULLS LAST, r.created_at DESC
      LIMIT $${paramIdx}`,
      [...params, limit]
    );

    const runs = await adminCalendarRuns(dataRes.rows.map((r) => r.course_run_id));
    const local = await pool.query<{ id: string; ref: string; invoice: string | null }>(
      `SELECT id::text AS id, enrolment_id AS ref, personal_invoice_number AS invoice FROM enrollment WHERE enrolment_id = ANY($1::text[])`,
      [dataRes.rows.map((r) => r.enrolment_reference)]);
    const localId = new Map(local.rows.map((r) => [r.ref, r.id]));
    const localInvoice = new Map(local.rows.map((r) => [r.ref, r.invoice]));
    const records = await loadEnrolmentRecords(dataRes.rows.map((r) => r.enrolment_reference));
    const data = dataRes.rows.map((r) => {
      const run = runs.get(String(r.course_run_id || ''));
      const state = adminCalendarState({ shown: run?.shown === true, removed: !run, courseCode: run?.courseCode || r.course_ref_code, enrolled: true });
      return {
        ...r,
        ticks: ticksOf(records, r.enrolment_reference, { invoice: localInvoice.get(r.enrolment_reference) }),
        enrollment_row_id: localId.get(r.enrolment_reference) || null,
        on_admin_calendar: state.onCalendar,
        calendar_reason: state.gap ? ADMIN_CALENDAR_GAP_LABEL[state.gap] : null,
        calendar_help: state.gap ? ADMIN_CALENDAR_GAP_HELP[state.gap] : null,
      };
    });

    return res.status(200).json({
      success: true,
      data,
      total: dataRes.rows.length,
    });
  } catch (err) {
    console.error('❌ ssg-enrolment-records error:', err);
    return res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : 'Internal server error',
    });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
