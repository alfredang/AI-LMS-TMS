import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { syncTentativeBookingCalendar } from '../../../lib/calendar/tentativeBookingCalendar';
import { fetchAndSyncRunSessions } from '../../../lib/ssg/syncRunSessions';

/**
 * Daily GAP-FILL session sync (cron). Pulls SSG sessions into local `course_session` for
 * active/upcoming runs that have no local sessions but have a learner, trainer, or linked
 * booking. Booking-only sync fills Admin Calendar session times.
 *
 * Per-run viewing already syncs on demand (class-sessions); this catches runs nobody opened.
 * Auth: x-api-key == EXTERNAL_API_KEY_FOR_CLAWDBOT.
 */
const CONCURRENCY = 5;
const MAX_RUNS = 500;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const apiKey = req.headers['x-api-key'];
  if (!apiKey || apiKey !== process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT) {
    return res.status(401).json({ success: false, error: 'Invalid or missing API key' });
  }

  // Optional bound for manual/test runs (e.g. ?limit=3). Defaults to the full cap.
  const limit = Math.min(MAX_RUNS, Math.max(1, parseInt(String(req.query.limit ?? ''), 10) || MAX_RUNS));

  try {
    const { rows: [tables] } = await pool.query(`SELECT to_regclass('public.order_intake') AS intake,
      to_regclass('public.tentative_class_booking') AS tentative`);
    const linkedBooking = tables?.intake ? `
      OR EXISTS (SELECT 1 FROM order_intake o
                  WHERE o.course_run_uuid = cr.id AND o.start_date = cr.start_date
                    AND o.cancelled_at IS NULL AND o.state <> 'cancelled')` : '';
    const tentativeBooking = tables?.tentative
      ? 'EXISTS (SELECT 1 FROM tentative_class_booking b WHERE b.course_run_uuid = cr.id)' : 'false';
    const targets = (await pool.query<{ id: string; course_run_id: string; has_people: boolean; tentative: boolean }>(
      `SELECT cr.id, cr.course_run_id, participants.has_people, ${tentativeBooking} AS tentative
         FROM course_run cr
        CROSS JOIN LATERAL (SELECT (
            EXISTS (SELECT 1 FROM enrollment e WHERE e.course_run_id = cr.id
                      AND LOWER(COALESCE(e.enrolment_status, '')) NOT IN ('admin removed', 'cancelled', 'withdrawn'))
            OR NULLIF(BTRIM(COALESCE(cr.tpg_assigned_trainer_name, '')), '') IS NOT NULL
            OR NULLIF(BTRIM(COALESCE(cr.assigned_trainer_name, '')), '') IS NOT NULL
            OR EXISTS (SELECT 1 FROM course_run_trainer crt WHERE crt.course_run_id = cr.id)
            OR EXISTS (SELECT 1 FROM trainer_invitation ti WHERE ti.course_run_id = cr.id AND ti.status = 'accepted')
          ) AS has_people) participants
        WHERE cr.end_date >= CURRENT_DATE AND cr.class_status::text <> 'Cancelled'
          AND COALESCE(cr.is_deleted, false) = false
          AND NOT EXISTS (SELECT 1 FROM course_session cs WHERE cs.course_run_id = cr.id AND COALESCE(cs.deleted, false) = false)
          AND (participants.has_people OR ${tentativeBooking} ${linkedBooking})
        ORDER BY cr.start_date ASC
        LIMIT $1`, [limit]
    )).rows;

    let synced = 0, withSessions = 0, empty = 0, failed = 0;
    const errors: Array<{ runId: string; error: string }> = [];
    for (let i = 0; i < targets.length; i += CONCURRENCY) {
      const batch = targets.slice(i, i + CONCURRENCY);
      const results = await Promise.all(batch.map(async (t) => ({
        t, r: await fetchAndSyncRunSessions(t.id, {
          bookingOnly: !t.has_people, bookingSource: t.tentative ? 'tentative' : 'storefront',
        }),
      })));
      for (const { t, r } of results) {
        if (!r.ok) { failed++; if (errors.length < 25) errors.push({ runId: t.course_run_id, error: r.error || 'unknown' }); continue; }
        synced++;
        if (r.upserted > 0) withSessions++; else empty++;
      }
    }

    // Only new staff bookings marked pending by the save route qualify. A session
    // might already have been filled from Class Details before this job ran.
    if (tables?.tentative) {
      const pending = await pool.query<{ id: string }>(`
        SELECT cr.id FROM course_run cr
        WHERE cr.is_deleted IS NOT TRUE AND cr.class_status IS DISTINCT FROM 'Cancelled'
          AND EXISTS (SELECT 1 FROM training_provider WHERE sync_google_calendar IS TRUE)
          AND cr.end_date >= (now() AT TIME ZONE 'Asia/Singapore')::date
          AND EXISTS (SELECT 1 FROM tentative_class_booking b
            WHERE b.course_run_uuid = cr.id AND to_jsonb(b)->>'calendar_pending' = 'true')
        ORDER BY cr.start_date, cr.id LIMIT $1`, [limit]).catch(error => {
          console.warn('[tentative-calendar] Pending booking lookup failed', error instanceof Error ? error.name : 'unknown');
          return { rows: [] };
        });
      for (const { id } of pending.rows) {
        const warning = await syncTentativeBookingCalendar(id);
        if (warning) console.warn('[tentative-calendar]', id, warning);
      }
    }

    return res.status(200).json({
      success: true,
      targets: targets.length,
      synced, withSessions, empty, failed,
      capped: targets.length >= limit,
      errors,
    });
  } catch (err: any) {
    console.error('❌ [sync-course-run-sessions]', err?.message || err);
    return res.status(500).json({ success: false, error: err?.message || 'Failed to sync sessions' });
  }
}
