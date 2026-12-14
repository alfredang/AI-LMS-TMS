import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { googleToTmsSyncAllowed } from '../../../lib/calendar/oneWayCalendarRule';
import { importCalendarLearners, loadStaffAddresses, type CalendarImportResult } from '../../../lib/calendar/importCalendarLearners';
import { classHasTrainerSql, fundedCourseSql } from '../../../lib/email/fundedClassEmailRule';

/**
 * External API: Import Google Calendar Guests as Learners
 *
 * SCHEDULE: daily 9:30 AM SGT (before the 10 AM funded class emails), job
 * import_calendar_learners, tenant opt-in. Funded (TGS) classes starting in the next
 * 14 days that have a trainer and a calendar event: every guest who is not staff and not
 * on the class yet is registered (account when new + Confirmed enrolment), or, when the
 * guest's name fits a learner already on the class, the email is added to that account.
 * Rule: lib/calendar/importCalendarLearners.ts. Reads the calendar only.
 *
 * POST /api/external/import-calendar-learners
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body: dryRun (default true), courseRunId (optional: one class), days (default 14)
 */

export async function runImport(opts: { dryRun?: boolean; courseRunId?: string; days?: number } = {}) {
  // One way, TMS to Google (user rule, 2026-12-14): nothing is read from the calendar.
  if (!googleToTmsSyncAllowed()) {
    return { dryRun: !!opts.dryRun, classesChecked: 0, enrolled: 0, linked: 0, classes: [] as CalendarImportResult[],
      skipped: 'Google Calendar is one way (TMS to Google): guests are not imported' };
  }
  const days = Math.min(60, Math.max(0, Number(opts.days ?? 14) || 14));
  const runs = (await pool.query(
    `SELECT cr.id FROM course_run cr JOIN course c ON c.id = cr.course_id
      WHERE ${fundedCourseSql('c')}
        AND cr.class_status IS DISTINCT FROM 'Cancelled' AND COALESCE(cr.is_deleted, false) = false
        AND ${classHasTrainerSql('cr')}
        AND EXISTS (SELECT 1 FROM course_run_calendar_event m WHERE m.course_run_id = cr.id)
        AND ($2::text IS NOT NULL AND (cr.course_run_id = $2 OR cr.id::text = $2)
             OR $2::text IS NULL AND cr.start_date BETWEEN (NOW() AT TIME ZONE 'Asia/Singapore')::date
                                                     AND (NOW() AT TIME ZONE 'Asia/Singapore')::date + $1::int)
      ORDER BY cr.start_date`,
    [days, opts.courseRunId || null],
  )).rows;
  const staff = await loadStaffAddresses();
  const classes: CalendarImportResult[] = [];
  for (const r of runs) {
    const res = await importCalendarLearners(r.id, { dryRun: !!opts.dryRun, staff });
    if (res.status !== 'ok' || res.enrolled.length || res.linked.length || res.skipped.some(s => s.reason !== 'staff address')) classes.push(res);
  }
  return {
    dryRun: !!opts.dryRun, classesChecked: runs.length,
    enrolled: classes.reduce((n, c) => n + c.enrolled.length, 0),
    linked: classes.reduce((n, c) => n + c.linked.length, 0),
    classes,
  };
}

export async function runAutomation() {
  return runImport({ dryRun: false });
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  const dryRun = !(input.dryRun === false || input.dryRun === 'false' || input.dryRun === '0');
  try {
    const out = await runImport({
      dryRun,
      courseRunId: typeof input.courseRunId === 'string' && input.courseRunId.trim() ? input.courseRunId.trim() : undefined,
      days: input.days !== undefined ? Number(input.days) : undefined,
    });
    return res.status(200).json({ success: true, ...out });
  } catch (err) {
    console.error('❌ import-calendar-learners error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
