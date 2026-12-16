import pool from '../db';
import { normalizeRole } from '../auth/requireRole';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { formatClassVenue, getTenantDefaultClassVenue } from '../class/classVenue';
import { adminCalendarClassShownSql, adminCalendarStatus, calendarTrainerNamesSql, classEndedSql } from './myCalendarRule';
import {
  CALENDAR_FEED_DAYS_AHEAD, CALENDAR_FEED_DAYS_BACK, CALENDAR_FEED_ROLES, feedPath,
  type CalendarFeedMode, type FeedClassDay,
} from './calendarFeedRule';

// The Admin Calendar's subscription feed (rule: lib/calendar/calendarFeedRule.ts).

/** The server secret the feed links are signed with; null = no feed (the buttons are hidden). */
export function calendarFeedSecret(): string | null {
  return process.env.JWT_SECRET || process.env.AI_OAUTH_ENCRYPTION_KEY || process.env.SCHEDULER_SECRET
    || process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT || null;
}

/** This user's feed path, or null without a server secret. */
export function calendarFeedPathFor(userId: string, mode: CalendarFeedMode): string | null {
  const key = calendarFeedSecret();
  return key ? feedPath(key, userId, mode) : null;
}

/** The feed is served only while its owner is an active account that still holds the role. */
export async function calendarFeedAllowed(userId: string, mode: CalendarFeedMode): Promise<boolean> {
  const r = await pool.query(
    `SELECT urm.role::text AS role
       FROM app_user au
       JOIN public.user_role_map urm ON urm.user_id = au.id
      WHERE au.id = $1::uuid
        AND (au.account_status IS NULL OR LOWER(au.account_status) = 'active')`,
    [userId]
  );
  return r.rows.some((row: { role: string }) => CALENDAR_FEED_ROLES[mode].includes(normalizeRole(row.role)));
}

const compactToIso = (c: string): string => (c && c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4, 6)}-${c.slice(6, 8)}` : '');

/**
 * The Admin Calendar's classes as feed days: the classes the Admin Calendar shows
 * (adminCalendarClassShownSql), with its status (adminCalendarStatus); a class with no
 * sessions yet is one all-day event on its start date, as on the calendar.
 */
export async function adminCalendarFeedDays(): Promise<FeedClassDay[]> {
  await ensureClassMembershipTables();
  const result = await pool.query(
    `
    WITH win AS (
      SELECT ((NOW() AT TIME ZONE 'Asia/Singapore')::date - $1::int) AS d_from,
             ((NOW() AT TIME ZONE 'Asia/Singapore')::date + $2::int) AS d_to
    ),
    runs AS (
      SELECT cr.id, cr.course_run_id, cr.class_status, cr.start_date, c.title AS course_title, c.course_code,
             COALESCE(NULLIF(BTRIM(cr.class_type), ''), 'Physical') AS class_type,
             cr.virtual_meeting_link,
             ${calendarTrainerNamesSql('cr')} AS trainer_names,
             ${classEndedSql('cr')} AS class_ended,
             cr.venue_block, cr.venue_street, cr.venue_building, cr.venue_floor, cr.venue_unit, cr.venue_postal_code
        FROM course_run cr
        JOIN course c ON c.id = cr.course_id
        CROSS JOIN win
       WHERE COALESCE(cr.is_deleted, false) = false
         AND cr.start_date <= win.d_to AND cr.end_date >= win.d_from
         AND ${adminCalendarClassShownSql('cr')}
    ),
    day_agg AS (
      SELECT cs.course_run_id, cs.start_date AS session_date,
             MIN(cs.start_time) AS start_time, MAX(cs.end_time) AS end_time
        FROM course_session cs
        JOIN runs r ON r.id = cs.course_run_id
       WHERE cs.deleted = false AND cs.start_date IS NOT NULL AND cs.start_date <> ''
       GROUP BY cs.course_run_id, cs.start_date
    ),
    ranked AS (
      SELECT da.*,
             DENSE_RANK() OVER (PARTITION BY da.course_run_id ORDER BY da.session_date) AS day_number,
             COUNT(*)     OVER (PARTITION BY da.course_run_id)                          AS total_days
        FROM day_agg da
    )
    SELECT r.*, k.session_date, k.start_time, k.end_time, k.day_number, k.total_days
      FROM runs r
      LEFT JOIN ranked k ON k.course_run_id = r.id
      CROSS JOIN win
     -- a class with no sessions yet shows on its start date unless it is Cancelled, as on the Admin Calendar
     WHERE (k.session_date IS NULL AND COALESCE(r.class_status::text, '') <> 'Cancelled')
        OR (k.session_date >= to_char(win.d_from, 'YYYYMMDD') AND k.session_date <= to_char(win.d_to, 'YYYYMMDD'))
     ORDER BY COALESCE(k.session_date, to_char(r.start_date, 'YYYYMMDD')) ASC, k.start_time ASC NULLS FIRST, r.course_run_id ASC
    `,
    [CALENDAR_FEED_DAYS_BACK, CALENDAR_FEED_DAYS_AHEAD]
  );

  const tenantVenue = result.rows.length > 0 ? await getTenantDefaultClassVenue() : '';
  const days: FeedClassDay[] = [];
  for (const row of result.rows) {
    const trainer = String(row.trainer_names || '').trim();
    const status = adminCalendarStatus({
      classStatus: row.class_status, hasLearners: true, hasTrainer: trainer !== '', ended: row.class_ended === true,
    });
    if (!status) continue;
    const noSessions = !row.session_date;
    // No sessions and shown red (Cancelled, or ended with no trainer): nothing to put on a calendar.
    if (noSessions && status === 'Cancelled') continue;
    const startDate = row.start_date instanceof Date
      ? `${row.start_date.getFullYear()}-${String(row.start_date.getMonth() + 1).padStart(2, '0')}-${String(row.start_date.getDate()).padStart(2, '0')}`
      : String(row.start_date || '').slice(0, 10);
    days.push({
      runUuid: row.id,
      runId: String(row.course_run_id || ''),
      title: row.course_title || '',
      courseCode: row.course_code || '',
      date: noSessions ? startDate : compactToIso(row.session_date),
      startTime: noSessions ? '' : (row.start_time || ''),
      endTime: noSessions ? '' : (row.end_time || ''),
      dayNumber: Number(row.day_number) || 1,
      totalDays: Number(row.total_days) || 1,
      status,
      mode: row.class_type,
      venue: /virtual/i.test(row.class_type) ? 'Online' : (formatClassVenue(row, tenantVenue) || ''),
      trainer,
      meetLink: row.virtual_meeting_link || '',
    });
  }
  return days;
}

/** The tenant's name for the calendar's title in the subscriber's app ('' when none). */
export async function calendarFeedTenantName(): Promise<string> {
  try {
    const r = await pool.query(
      `SELECT COALESCE(NULLIF(BTRIM(company_shortname), ''), NULLIF(BTRIM(company_name), '')) AS name
         FROM training_provider ORDER BY created_at ASC LIMIT 1`
    );
    return r.rows[0]?.name || '';
  } catch { return ''; }
}
