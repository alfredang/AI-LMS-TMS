import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { followOnGoogleSoon, syncToAdminCalendar } from '../../../lib/calendar/adminCalendarSync';
import { ADMIN_CALENDAR_GAP_HELP, adminCalendarState } from '../../../lib/calendar/adminCalendarStateRule';

/**
 * POST /api/admin/enrolment-actions
 *
 * Body: { action: string, enrollmentIds?: string[] }
 *
 * Actions:
 *   - toggle-field: { enrollmentId, field: 'invoice', value: boolean }
 *   - sync-calendar: puts every upcoming enrolment's class on the TMS Admin Calendar; Google Calendar follows
 *   - sync-invoice: matches against billing_history
 *   - sync-grants: matches against ssg_grants
 *   - add-to-calendar: { enrollmentIds } — the same for the chosen enrolments
 *   - generate-invoice: { enrollmentIds } — creates QB invoices (placeholder)
 */

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });

  const { action } = req.body || {};

  try {
    // Toggle a single field
    if (action === 'toggle-field') {
      const { enrollmentId, field, value } = req.body;
      if (!enrollmentId) return res.status(400).json({ success: false, error: 'enrollmentId required' });
      // The calendar tick is not a field staff set: it says whether the class is on the Admin Calendar.
      const colMap: Record<string, string> = { invoice: 'personal_invoice_number' };
      const col = colMap[field];
      if (!col) return res.status(400).json({ success: false, error: 'Invalid field' });
      const dbVal = value ? 'MANUAL' : null;
      await pool.query(`UPDATE enrollment SET ${col} = $1, updated_at = NOW() WHERE id = $2`, [dbVal, enrollmentId]);
      return res.status(200).json({ success: true });
    }

    // Both calendar actions: the class goes on the TMS Admin Calendar first, then its Google Calendar
    // event is written from the class in the background (lib/calendar/adminCalendarSync.ts).
    if (action === 'sync-calendar' || action === 'add-to-calendar') {
      const { enrollmentIds } = req.body;
      const chosen = action === 'add-to-calendar';
      if (chosen && !Array.isArray(enrollmentIds)) return res.status(400).json({ success: false, error: 'enrollmentIds required' });

      const { rows } = await pool.query<{ id: string; run: string; enrolment_id: string | null }>(`
        SELECT e.id, e.course_run_id::text AS run, NULLIF(TRIM(e.enrolment_id), '') AS enrolment_id
          FROM enrollment e
          JOIN course_run cr ON cr.id = e.course_run_id
         WHERE ${chosen ? 'e.id = ANY($1::uuid[])' : `cr.start_date::date >= (NOW() AT TIME ZONE 'Asia/Singapore')::date
           AND COALESCE(cr.class_status::text, '') <> 'Cancelled'`}
           AND LOWER(COALESCE(e.enrolment_status::text, '')) NOT IN ('admin removed', 'cancelled', 'withdrawn')`,
        chosen ? [enrollmentIds] : []);

      const runs = await syncToAdminCalendar(rows.map((r) => ({ run: r.run, enrolmentRef: r.enrolment_id })));
      const results = rows.map((r) => {
        const run = runs.get(r.run);
        const state = adminCalendarState({ shown: run?.shown === true, removed: !run, courseCode: run?.courseCode, enrolled: !!r.enrolment_id });
        return { id: r.id, success: state.onCalendar, ...(state.gap ? { error: ADMIN_CALENDAR_GAP_HELP[state.gap] } : {}) };
      });
      if (chosen) {
        for (const id of enrollmentIds) {
          if (!rows.some((r) => r.id === id)) results.push({ id, success: false, error: 'This enrolment is not active, or was not found.' });
        }
      }
      const following = followOnGoogleSoon(runs.values());
      return res.status(200).json({
        success: true, results,
        checked: rows.length, matched: results.filter((r) => r.success).length, googleFollowing: following,
      });
    }

    // Sync Invoice
    if (action === 'sync-invoice') {
      const result = await pool.query(`
        UPDATE enrollment e
        SET personal_invoice_number = bh.invoice_number, updated_at = NOW()
        FROM billing_history bh
        WHERE (e.personal_invoice_number IS NULL OR e.personal_invoice_number = '')
          AND bh.invoice_number IS NOT NULL AND bh.invoice_number <> ''
          AND LOWER(COALESCE(bh.email, '')) = LOWER(COALESCE((SELECT au.email FROM app_user au WHERE au.id = e.user_id), e.email))
          AND LOWER(COALESCE(bh.course_code, '')) = LOWER(COALESCE(e.course_reference, ''))
        RETURNING e.id
      `);
      return res.status(200).json({ success: true, matched: result.rows.length });
    }

    // Sync Grants
    if (action === 'sync-grants') {
      const result = await pool.query(`
        UPDATE enrollment e
        SET grant_id = sg.grant_id,
            grant_amount = CASE WHEN COALESCE(sg.approved_grant_amount, '0.00') <> '0.00' THEN sg.approved_grant_amount ELSE sg.estimated_grant_amount END,
            updated_at = NOW()
        FROM ssg_grants sg
        WHERE sg.enrollment_id = e.enrolment_id
          AND e.enrolment_id IS NOT NULL AND e.enrolment_id <> ''
          AND (e.grant_id IS NULL OR e.grant_id = '')
          AND sg.grant_id IS NOT NULL
        RETURNING e.id
      `);
      return res.status(200).json({ success: true, matched: result.rows.length });
    }

    return res.status(400).json({ success: false, error: 'Unknown action' });
  } catch (err: any) {
    console.error('❌ enrolment-actions error:', err);
    const msg = err instanceof Error ? err.message : 'Internal server error';
    return res.status(500).json({ success: false, error: msg });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
