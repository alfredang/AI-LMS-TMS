import pool from '../db';
import { normalizedGuests, type Applied, type Projection } from './adminCalendarProjection';
import { loadBasicLmsClass, ensureMmsCalendarSchema } from './basicCalendarRuntime';
import type { BasicCalendarClass } from './basicClassCalendar';
import type { CalendarClient } from './calendarClient';
import { pendingFundedCalendar } from './mmsCalendarResolution';
import { patchCalendarStatus, type CalendarReport } from './manualStatusCalendar';
import { ensureClassCalendarEvent, restoreClassCalendarEvents, storeClassMeetIfMissing, syncExistingCalendarCourseInfo, withRunLock } from './ensureClassCalendarEvent';
import { readCalendarCourseInfo } from './courseInfoDescription';

function review(reason: string): CalendarReport { return { status: 'review', reason }; }

async function linkedEvents(key: string, calendarId: string) {
  const booking = key.startsWith('class:');
  return (await pool.query<{ day: string; event_id: string; owned: boolean; run: string | null; series: string | null }>(booking ? `
    SELECT session_key AS day, event_id, owned, NULL AS run, NULL AS series FROM calendar_class_event b
    WHERE calendar_id=$2 AND class_key=$1 AND manual_cancelled_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM course_run_calendar_event m WHERE m.google_event_id=b.event_id OR m.base_event_id=b.event_id)` : `
    SELECT m.event_date::text AS day, m.google_event_id AS event_id, b.owned, cr.course_run_id AS run, m.base_event_id AS series
      FROM course_run_calendar_event m JOIN course_run cr ON cr.id=m.course_run_id
      LEFT JOIN calendar_class_event b ON b.calendar_id=$2 AND b.event_id=m.google_event_id
     WHERE m.course_run_id=$1 AND b.manual_cancelled_at IS NULL ORDER BY m.event_date`, [key, calendarId])).rows;
}

// Cancel only mapped days. Keep the binding and record recovery data BEFORE the Google patch.
async function hideDays(key: string, client: CalendarClient, days?: Set<string>) {
  const { calendar, calendarId } = client;
  const mappings = await linkedEvents(key,calendarId);
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });
  for (const m of mappings) {
    if (days && !days.has(m.day)) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(m.day) || m.day < today) continue;
    const event = (await calendar.events.get({ calendarId, eventId: m.event_id })).data;
    if (event.status === 'cancelled') continue;
    const info = readCalendarCourseInfo(event.description || '');
    if (event.id !== m.event_id || info.mmsClassId.length || event.recurrence?.length ||
        info.courseRunId.some(id => id !== m.run) ||
        (!m.owned && !(m.run && info.courseRunId.includes(m.run)))) throw Error('Unverified Calendar binding');
    await pool.query(`INSERT INTO admin_calendar_hidden_event(class_key,calendar_id,event_id,event_date,previous_status)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [key,calendarId,m.event_id,m.day,event.status === 'tentative' ? 'tentative' : 'confirmed']);
    await patchCalendarStatus(client,m.event_id,event.etag,'cancelled');
  }
}

async function restoreDays(key: string, client: CalendarClient, dates: string[]) {
  const { calendar, calendarId } = client;
  const { rows } = await pool.query(`SELECT event_id, previous_status FROM admin_calendar_hidden_event
    WHERE class_key=$1 AND calendar_id=$2 AND event_date=ANY($3::date[])`, [key,calendarId,dates]);
  for (const row of rows) {
    const event = (await calendar.events.get({ calendarId, eventId: row.event_id })).data;
    if (event.status === 'cancelled') await patchCalendarStatus(client,row.event_id,event.etag,row.previous_status);
    await pool.query('DELETE FROM admin_calendar_hidden_event WHERE class_key=$1 AND calendar_id=$2 AND event_id=$3',
      [key,calendarId,row.event_id]);
  }
}

async function classInput(p: Projection): Promise<BasicCalendarClass> {
  const first = p.rows[0];
  if (!p.key.startsWith('class:')) {
    try {
      const input = await loadBasicLmsClass(p.key);
      if (!input) throw Error('Missing run');
      if (p.venue) for (const session of input.sessions) session.venue = p.venue;
      return input;
    } catch (error) {
      // A new registration can use one provisional span when SSG has no sessions.
      // A temporary SSG outage must never replace or shorten an established schedule.
      if (!(error instanceof Error) || !/^ssg_(sessions_unavailable|session_schedule_requires_review|run_identity_required)$/.test(error.message)
          || !first.courseCode.startsWith('TGS-')) throw error;
      const mapped = await pool.query('SELECT 1 FROM course_run_calendar_event WHERE course_run_id=$1 LIMIT 1', [p.key]);
      if (mapped.rowCount || !(first.calendarBookings?.length || first.tentativeBookings?.length || first.noSessions)) throw error;
    }
  }
  const input = pendingFundedCalendar({ courseCode: first.courseCode, title: first.courseTitle,
    startDate: p.start, endDate: first.calendarBookings?.map(b => b.end).sort().at(-1) || p.end, email: null });
  if (!p.key.startsWith('class:')) input.lmsRunId = p.key;
  return input;
}

export async function syncDisplay(p: Projection, prior: Applied | undefined, client: CalendarClient, previousGuests: string[]): Promise<CalendarReport> {
  const { key, snapshot } = p;
  const booking = key.startsWith('class:');
  if (!p.rows.length) {
    if (!p.mayRemove || prior?.status === 'hidden') return { status: 'unchanged' };
    await ensureMmsCalendarSchema();
    await withRunLock(key, () => hideDays(key,client));
    return { status: 'removed' };
  }
  // If a staff reopening stayed invisible, defer restoring the original event
  // until a registration actually makes the class appear.
  if (!booking && (await pool.query("SELECT to_regclass('public.course_run_calendar_cancellation') AS present")).rows[0]?.present) {
    const recovery = await pool.query('SELECT 1 FROM course_run_calendar_cancellation WHERE course_run_id=$1 AND calendar_id=$2 LIMIT 1', [key,client.calendarId]);
    if (recovery.rowCount) {
      const restored = await restoreClassCalendarEvents(key);
      if (restored.status !== 'restored') return review('Check the original class event before reopening.');
    }
  }
  const input = await classInput(p);
  input.attendees = snapshot.guests;
  input.removeAttendees = normalizedGuests(prior?.guests || previousGuests).filter(g => !snapshot.guests.includes(g));
  input.adminStatus = snapshot.status;
  const dates = input.sessions.map(s => s.date);
  snapshot.dates = dates;
  await ensureMmsCalendarSchema();
  const dropped = await withRunLock(key, async () => {
    await restoreDays(key,client,dates);
    if (booking) return [];
    if (snapshot.identity) await restoreDays(snapshot.identity,client,dates);
    const mapped = await linkedEvents(key,client.calendarId);
    const missing = dates.filter(d => !mapped.some(m => m.day === d));
    const old = mapped.filter(m => !dates.includes(m.day));
    // Never match moves by title or steal another day's event. Only pair days of the same run.
    if (old.length && missing.length) {
      if (old.length !== missing.length || old.some(m => !m.owned)) throw Error('Ambiguous schedule move');
      input.movedDays = Object.fromEntries(missing.map((date,i) => [date,old[i].day]));
      return [];
    }
    return old.map(m => m.day);
  });
  const result = await ensureClassCalendarEvent(input, { notify: false, bookingStatusSync: booking });
  if (result.status !== 'ok' || result.errors || result.reviews || result.suppressedSessionKeys?.length ||
      !result.eventIds?.length) return review(result.reason || result.reasons?.[0] || 'Verify class event mapping.');
  if (dropped.length) await withRunLock(key, () => hideDays(key,client,new Set(dropped)));
  if (!booking && !input.registrationFirst) {
    // Description enrichment is independent of the invitation and may fail without resending it.
    try {
      if (result.meetLink) await storeClassMeetIfMissing(key,result.meetLink);
      await syncExistingCalendarCourseInfo({ courseRunId: key });
    } catch { console.warn('[calendar-display] Check class details',key); }
  }
  return { status: 'synced' };
}
