import type { Pool } from 'pg';

type SsgSession = {
  id?: unknown;
  sessionId?: unknown;
  startDate?: unknown;
  endDate?: unknown;
  startTime?: unknown;
  endTime?: unknown;
  modeOfTraining?: unknown;
  venue?: unknown;
  deleted?: unknown;
};

function compactDate(value: unknown): string {
  const date = String(value ?? '').trim().replace(/-/g, '');
  const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
  if (!/^\d{8}$/.test(date) || !Number.isFinite(Date.parse(iso)) || new Date(iso).toISOString().slice(0, 10) !== iso) {
    throw new Error('SSG returned a session without a valid date');
  }
  return date;
}

/** Fill an empty local schedule from SSG without changing the run or refreshing Google Calendar. */
export async function fillBookedRunSessions(
  db: Pick<Pool, 'query'>, runUuid: string, sessions: SsgSession[], source: 'storefront' | 'tentative' = 'storefront',
): Promise<number> {
  const active = new Map<string, object>();
  for (const [index, session] of sessions.entries()) {
    if (session.deleted === true || session.deleted === 'true') continue;
    const id = String(session.id || session.sessionId || '').trim();
    if (!id) throw new Error('SSG returned a session without an ID');
    active.set(id, {
      id,
      number: id.match(/-S(\d+)\b/i)?.[1] ?? String(index + 1),
      start_date: compactDate(session.startDate),
      end_date: compactDate(session.endDate || session.startDate),
      start_time: String(session.startTime ?? '').trim(),
      end_time: String(session.endTime ?? '').trim(),
      mode: String(session.modeOfTraining ?? '').trim(),
      venue: session.venue ?? {},
    });
  }
  if (!active.size) return 0;

  const result = await db.query(`
    WITH booked_run AS (
      SELECT cr.id
        FROM course_run cr
       WHERE cr.id = $1 AND cr.class_status::text <> 'Cancelled' AND COALESCE(cr.is_deleted, false) = false
         AND ${source === 'tentative' ? `EXISTS (SELECT 1 FROM tentative_class_booking b WHERE b.course_run_uuid = cr.id)`
           : `EXISTS (SELECT 1 FROM order_intake o
                      WHERE o.course_run_uuid = cr.id AND o.start_date = cr.start_date
                        AND o.cancelled_at IS NULL AND o.state <> 'cancelled')`}
         AND NOT EXISTS (SELECT 1 FROM course_session cs
                          WHERE cs.course_run_id = cr.id AND COALESCE(cs.deleted, false) = false
                            AND NULLIF(BTRIM(cs.start_date), '') IS NOT NULL)
       FOR UPDATE
    )
    INSERT INTO course_session (course_run_id, ssg_session_id, session_number,
                                start_date, end_date, start_time, end_time, mode_of_training, venue, deleted)
    SELECT booked_run.id, s.id, s.number, s.start_date, s.end_date, s.start_time, s.end_time, s.mode, s.venue, false
      FROM booked_run
      CROSS JOIN jsonb_to_recordset($2::jsonb) AS s(id text, number text, start_date text, end_date text,
                                                   start_time text, end_time text, mode text, venue jsonb)
    ON CONFLICT (course_run_id, ssg_session_id) DO UPDATE SET
      session_number = EXCLUDED.session_number, start_date = EXCLUDED.start_date, end_date = EXCLUDED.end_date,
      start_time = EXCLUDED.start_time, end_time = EXCLUDED.end_time, mode_of_training = EXCLUDED.mode_of_training,
      venue = EXCLUDED.venue, deleted = false, updated_at = NOW()
    WHERE course_session.deleted IS TRUE OR NULLIF(BTRIM(course_session.start_date), '') IS NULL
  `, [runUuid, JSON.stringify([...active.values()])]);
  return result.rowCount ?? 0;
}
