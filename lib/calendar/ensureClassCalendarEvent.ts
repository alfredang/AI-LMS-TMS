import type { BasicCalendarClass, BasicCalendarWriteOptions } from './basicClassCalendar';
import { loadBasicLmsClass, writeBasicCalendar } from './basicCalendarRuntime';
import { classMemberSql } from '../enrolment/classMembership';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import type { calendar_v3 } from 'googleapis';
import type { PoolClient } from 'pg';
import pool from '../db';
import { getCalendarClient, getCalendarReadClient } from './calendarClient';
import { eventBelongsToRun } from './eventMatch';
import { getTrainingPartnerIdentifiers } from '../trainingPartnerIdentifiers';
import { RUN_COURSE_CODE_SQL } from '../courseCode';
import { getBaseUrl } from '../config';
import { calendarCoursewareLoginUrl, enrichCalendarCourseDescription, readCalendarCourseInfo, type CalendarCourseInfo } from './courseInfoDescription';
import { emptyCourseInfoRefresh, refreshExistingCalendarCourseInfo, type CourseInfoRun, type CourseInfoRefreshResult } from './courseInfoRefresh';
import { ensureEventMeet } from './eventMeet';
import { ensureMeetAutoRecording } from './meetRecording';
import { calendarWsqCourseSql } from './myCalendarRule';
import { bookingClassKey, pendingFundedCalendar } from './mmsCalendarResolution';
import { classTitleForMode } from './ssgCalendarSchedule';

/**
 * Single, idempotent "make the class's calendar events exist" helper + its
 * counterparts (remove, attendee-sync). Replaces the fuzzy-match-only model with
 * a durable per-session-date mapping (course_run_calendar_event) guarded by a
 * Postgres advisory lock, so creation is exact and race-safe.
 *
 * MMS, DA/CA and scheduled enrolment callers delegate basic event writes to
 * the same engine. Existing description enrichment remains a separate phase.
 */

const SGT = 'Asia/Singapore';

const sessionIso = (v: string | null): string | null => {
  if (!v) return null;
  const s = String(v).replace(/-/g, '');
  return s.length >= 8 ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null;
};

interface RunMeta {
  id: string; course_run_id: string; course_code: string | null;
  title: string; start_date: string | null; end_date: string | null;
  course_code_aliases: string[];
}

async function loadRun(courseRunId: string): Promise<RunMeta | null> {
  const r = await pool.query<RunMeta>(
    `SELECT cr.id, cr.course_run_id, ${RUN_COURSE_CODE_SQL} AS course_code, c.title,
            array_remove(ARRAY[c.course_code,c.new_course_code] || ARRAY(SELECT h.code FROM course_code_history h WHERE h.course_id = c.id),NULL) AS course_code_aliases,
            cr.start_date::text AS start_date, cr.end_date::text AS end_date
       FROM course_run cr JOIN course c ON c.id = cr.course_id
      WHERE cr.id::text = $1 OR cr.course_run_id = $1 LIMIT 1`,
    [courseRunId]
  );
  return r.rows[0] ?? null;
}

async function sessionDates(db: PoolClient, runUuid: string, fallbackStart: string | null): Promise<string[]> {
  const sess = (await db.query(
    `SELECT DISTINCT start_date::text AS start_date FROM course_session WHERE course_run_id = $1 AND (deleted IS NOT TRUE)`,
    [runUuid]
  )).rows;
  let dates = sess.map(r => sessionIso(r.start_date)).filter(Boolean) as string[];
  if (dates.length === 0 && fallbackStart) dates = [String(fallbackStart).slice(0, 10)];
  return Array.from(new Set(dates)).sort();
}

/** Run `fn` while holding a per-course-run advisory lock (cross-request safe). */
async function withRunLock<T>(runUuid: string, fn: (db: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(`SELECT pg_advisory_lock(hashtext($1))`, [`class-cal:${runUuid}`]);
    return await fn(client);
  } finally {
    await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [`class-cal:${runUuid}`]).catch(() => {});
    client.release();
  }
}

/** A staff type change edits only the existing event titles. Target mapped occurrences
 * individually so each keeps its day number, including when a series is shared. */
export async function syncClassCalendarTitle(runUuid: string): Promise<string | undefined> {
  const review = 'Class type saved. Check Google Calendar because some event titles could not be verified.';
  try {
    const client = await getCalendarClient();
    if (!client) return 'Class type saved. Google Calendar sync is disabled.';
    const { calendar, calendarId } = client;
    return await withRunLock(runUuid, async db => {
      // Read the latest committed mode under the same lock as event creation and moves.
      const run = (await db.query(`
        SELECT cr.course_run_id, cr.class_type, cr.start_date::text
          FROM course_run cr WHERE cr.id = $1 AND cr.is_deleted IS NOT TRUE
           AND cr.class_status IS DISTINCT FROM 'Cancelled' AND ${calendarWsqCourseSql('cr')}`, [runUuid])).rows[0];
      if (!run) return;
      const mapped = (await db.query<{ google_event_id: string; day: string }>(`
        SELECT google_event_id, event_date::text AS day FROM course_run_calendar_event
         WHERE course_run_id = $1 ORDER BY event_date`, [runUuid])).rows;
      const targets = new Map(mapped.map(row => [row.day, row.google_event_id]));
      const dates = await sessionDates(db, runUuid, run.start_date);
      let failed = false;
      // Older events may have a run label but no mapping. Never match by title alone.
      if (run.course_run_id && dates.some(date => !targets.has(date))) {
        try {
          const matches = new Map<string, string[]>();
          let pageToken: string | undefined;
          do {
            const page = (await calendar.events.list({ calendarId, q: run.course_run_id, singleEvents: true,
              timeZone: 'Asia/Singapore', timeMin: dates[0] + 'T00:00:00+08:00',
              timeMax: dates[dates.length - 1] + 'T23:59:59+08:00', pageToken })).data;
            for (const event of page.items || []) {
              const day = event.start?.date || event.start?.dateTime?.slice(0, 10);
              if (!event.id || !day || event.status === 'cancelled' || targets.has(day) || !dates.includes(day)) continue;
              if (!readCalendarCourseInfo(event.description || '').courseRunId.includes(run.course_run_id)) continue;
              matches.set(day, [...(matches.get(day) || []), event.id]);
            }
            pageToken = page.nextPageToken || undefined;
          } while (pageToken);
          for (const [date, ids] of matches) {
            if (ids.length === 1) targets.set(date, ids[0]);
            else failed = true;
          }
        } catch { failed = true; }
      }
      const get = async (eventId: string) => (await calendar.events.get({ calendarId, eventId })).data;
      for (const eventId of new Set(targets.values())) {
        try {
          const event = await get(eventId);
          const info = readCalendarCourseInfo(event.description || '');
          if (event.status === 'cancelled' || !event.summary || event.recurrence?.length ||
              (!mapped.some(row => row.google_event_id === eventId) && !info.courseRunId.includes(run.course_run_id)) ||
              info.courseRunId.some(id => id !== run.course_run_id) || info.mmsClassId.length) {
            failed = true;
            continue;
          }
          const summary = classTitleForMode(event.summary, run.class_type?.trim().toLowerCase() === 'virtual');
          if (summary === event.summary) continue;
          if (!event.etag) { failed = true; continue; }
          await calendar.events.patch({ calendarId, eventId, sendUpdates: 'none', requestBody: { summary } },
            { headers: { 'If-Match': event.etag } });
          if ((await get(eventId)).summary !== summary) failed = true;
        } catch { failed = true; }
      }
      if (failed || (targets.size && dates.some(date => !targets.has(date)))) return review;
      if (!targets.size) return 'Class type saved. No matching Google Calendar event was found.';
    });
  } catch { return review; }
}

export interface EnsureResult { status: 'ok' | 'skipped'; created: number; adopted: number; kept: number; errors: number; reason?: string;
  descriptionsUpdated?: number; descriptionConflicts?: number; meetLink?: string; }

export async function storeClassMeetIfMissing(runId: string, link: string): Promise<void> {
  await pool.query(`UPDATE course_run SET virtual_meeting_link = $2, virtual_meeting_provider = 'google_meet',
      virtual_meeting_synced_at = NOW(), updated_at = NOW()
    WHERE id = $1 AND COALESCE(virtual_meeting_link, '') = ''`, [runId, link]);
}

/** Shared by existing ensure/reconcile and trainer-confirmation paths. No attendee changes. */
export async function stampCalendarCourseInfo(calendar: calendar_v3.Calendar, calendarId: string,
  eventId: string, info: CalendarCourseInfo, now = new Date()) {
  const fresh = (await calendar.events.get({ calendarId, eventId })).data;
  if (fresh.status === 'cancelled') return { status: 'conflict' as const, reason: 'event_cancelled' };
  const locationInfo = readCalendarCourseInfo(fresh.location || '');
  if (info.courseRunId && locationInfo.courseRunId.some(id => id !== info.courseRunId)) {
    return { status: 'conflict' as const, reason: 'conflicting_location_run_id' };
  }
  const update = enrichCalendarCourseDescription(fresh.description, info, now);
  if (update.status !== 'updated') return update;
  if (!fresh.etag) return { status: 'conflict' as const, reason: 'missing_event_version' };
  await calendar.events.patch({ calendarId, eventId, requestBody: { description: update.description }, sendUpdates: 'none' },
    { headers: { 'If-Match': fresh.etag } });
  const verified = (await calendar.events.get({ calendarId, eventId })).data;
  if (verified.status === 'cancelled' || verified.description !== update.description) throw new Error('Calendar description readback failed');
  return update;
}

/**
 * Resolve an LMS run or accept a verified MMS/LMS class snapshot. Share basic
 * event creation/adoption and optional explicit guest changes under one lock.
 * Callers run syncExistingCalendarCourseInfo for description/Meet enrichment.
 */
export async function ensureClassCalendarEvent(input: string | BasicCalendarClass,
  options: BasicCalendarWriteOptions = {}): Promise<EnsureResult & { updated?: number; unchanged?: number; attendeesAdded?: number; notificationRequests?: number; reviews?: number; eventIds?: string[]; reasons?: string[]; warnings?: string[]; suppressedSessionKeys?: string[] }> {
  const empty: EnsureResult = { status: 'skipped', created: 0, adopted: 0, kept: 0, errors: 0 };
  const client = await (options.dryRun ? getCalendarReadClient() : getCalendarClient());
  if (!client) return { ...empty, reason: 'calendar sync disabled' };
  try {
    const resolved = typeof input === 'string' ? await loadBasicLmsClass(input) : input;
    if (!resolved) return { ...empty, reason: 'course run not found' };
    if (options.missingDates) {
      if (!resolved.lmsRunId || !resolved.usesSsgSchedule) return { ...empty, reason: 'class is managed outside the TMS Calendar' };
      const { desired } = await loadClassCalendarGuests(resolved.lmsRunId, false);
      resolved.attendees = [...desired].filter(address => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address) && address.length <= 254);
    }
    if (resolved.sessions.some(session => session.mode !== 'Virtual' && !session.venue)) {
      let address='';
      try { address=(await getTrainingPartnerIdentifiers()).companyAddress || ''; }
      catch(error){if(!resolved.registrationFirst)throw error;}
      if(!address && resolved.registrationFirst) {
        address='Venue to be arranged by TIA';
        resolved.warnings=[...(resolved.warnings || []),'venue_for_human_review'];
      }
      resolved.sessions = resolved.sessions.map(session => ({ ...session, venue: session.venue || address }));
    }
    return await writeBasicCalendar(resolved, client, options);
  } catch (error) {
    return { ...empty, errors: 1, reason: error instanceof Error && /^(ssg_|session_schedule|invalid_basic|multiple_sessions|mms_class_mapping|class_source_changed)/.test(error.message)
      ? error.message : 'basic_calendar_requires_review' };
  }
}

/** Appended to the existing three-hour job and reused after SSG imports/syncs.
 * Fully mapped/ongoing classes and classes without learners or local sessions
 * can be enriched. This path never creates/adopts events or modifies participants.
 */
export async function syncExistingCalendarCourseInfo(options: { courseRunId?: string; daysAhead?: number; now?: Date; dryRun?: boolean } = {}): Promise<CourseInfoRefreshResult> {
  const client = await (options.dryRun ? getCalendarReadClient() : getCalendarClient());
  if (!client) return { ...emptyCourseInfoRefresh(), status: 'skipped', reason: 'calendar sync disabled' };
  const now = options.now || new Date();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: SGT, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const end = new Date(`${today}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + Math.max(1, Math.min(options.daysAhead ?? 365, 730)) + 1);
  const until = end.toISOString().slice(0, 10);
  const target = options.courseRunId ? await loadRun(options.courseRunId) : null;
  if (options.courseRunId && (!target?.start_date || (target.end_date || target.start_date) < today)) {
    return { ...emptyCourseInfoRefresh(), status: 'skipped', reason: 'no upcoming course run' };
  }
  const from = target?.start_date && target.start_date > today ? target.start_date : today;
  const targetEnd = target ? new Date(`${target.end_date || target.start_date}T00:00:00Z`) : end;
  if (target) targetEnd.setUTCDate(targetEnd.getUTCDate() + 1);
  const to = target && targetEnd < end ? targetEnd.toISOString().slice(0, 10) : until;
  if (from >= to) return { ...emptyCourseInfoRefresh(), status: 'skipped', reason: 'outside upcoming window' };
  const readRuns = async (): Promise<CourseInfoRun[]> => {
    const rows = (await pool.query(`SELECT cr.id, cr.course_run_id, ${RUN_COURSE_CODE_SQL} AS course_code, c.title,
      cr.start_date::text, COALESCE(cr.end_date,cr.start_date)::text AS end_date,
      (cr.is_deleted IS NOT TRUE AND COALESCE(cr.class_status::text,'') <> 'Cancelled') AS active,
      array_remove(ARRAY[c.course_code,c.new_course_code] || ARRAY(SELECT h.code FROM course_code_history h WHERE h.course_id=c.id),NULL) AS aliases,
      ARRAY(SELECT cs.start_date::text FROM course_session cs WHERE cs.course_run_id=cr.id AND cs.deleted IS NOT TRUE AND cs.start_date IS NOT NULL) AS dates,
      COALESCE((SELECT json_agg(json_build_object('eventId',ce.google_event_id,'date',ce.event_date::text))
        FROM course_run_calendar_event ce WHERE ce.course_run_id=cr.id),'[]'::json) AS mappings
      FROM course_run cr JOIN course c ON c.id=cr.course_id
      WHERE cr.start_date < $2::date AND COALESCE(cr.end_date,cr.start_date) >= $1::date`, [from, to])).rows;
    return rows.map(row => ({ id: row.id, courseRunId: /^\d+$/.test(row.course_run_id || '') ? row.course_run_id : null, courseCode: row.course_code, title: row.title,
      courseCodeAliases: row.aliases, active: row.active, startDate: row.start_date, endDate: row.end_date,
      sessionDates: (row.dates as string[]).map(value => sessionIso(value)!).filter(Boolean), mappings: row.mappings }));
  };
  // Same Company Settings connection used by the existing website schedule reader.
  // Resolve lazily: tenants/events without C-code classes do not need MMS credentials.
  let mmsConnection: Promise<{ baseUrl: string; apiKey: string }> | undefined;
  const getMmsConnection = () => mmsConnection ||= pool.query(`SELECT tertiary_courses_sg_url, tertiary_courses_sg_api_key, magento_backend_url FROM training_provider LIMIT 1`)
    .then(result => ({ baseUrl: result.rows[0]?.tertiary_courses_sg_url || result.rows[0]?.magento_backend_url || '',
      apiKey: result.rows[0]?.tertiary_courses_sg_api_key || '' }));
  const { calendar, calendarId } = client;
  return refreshExistingCalendarCourseInfo({
    runs: readRuns,
    coursewareUrl: async run => {
      if (/^TGS-\d+$/i.test(run.courseCode || '') && /^\d+$/.test(run.courseRunId || '')) {
        return calendarCoursewareLoginUrl(getBaseUrl(), 'tms');
      }
      if (/^C\d+$/i.test(run.courseCode || '') && run.mmsClassId) {
        return calendarCoursewareLoginUrl((await getMmsConnection()).baseUrl, 'mms');
      }
      return null;
    },
    mmsCourse: async code => {
      const { baseUrl, apiKey } = await getMmsConnection();
      if (!baseUrl || !apiKey) throw new Error('mms_api_unconfigured');
      try {
        const url = new URL(baseUrl.replace(/\/+$/, '') + '/courses/api_schedule');
        if (url.username || url.password || url.hash || url.search || (url.protocol !== 'https:'
          && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new Error('invalid_connection');
        url.searchParams.set('sku', code);
        const response = await fetch(url, { headers: { 'X-API-Key': apiKey, Accept: 'application/json' },
          cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(6000) });
        if (!response.ok) throw new Error('mms_api_unavailable');
        return await response.json();
      } catch { throw new Error('mms_api_unavailable'); } // Never expose keys, URLs or upstream response bodies.
    },
    events: async () => {
      const events: calendar_v3.Schema$Event[] = [], seen = new Set<string>();
      let pageToken: string | undefined;
      do {
        const page = (await calendar.events.list({ calendarId, timeMin: `${from}T00:00:00+08:00`, timeMax: `${to}T00:00:00+08:00`,
          singleEvents: true, showDeleted: false, maxResults: 2500, pageToken })).data;
        events.push(...page.items || []);
        pageToken = page.nextPageToken || undefined;
        if (pageToken && (seen.has(pageToken) || seen.size >= 100)) throw new Error('Calendar event inventory incomplete');
        if (pageToken) seen.add(pageToken);
      } while (pageToken);
      return events;
    },
    get: async eventId => (await calendar.events.get({ calendarId, eventId })).data,
    patch: async (eventId, description, etag) => {
      await calendar.events.patch({ calendarId, eventId, requestBody: { description }, sendUpdates: 'none' }, { headers: { 'If-Match': etag } });
    },
    ensureMeet: event => ensureEventMeet(event, {
      calendarId,
      get: async eventId => (await calendar.events.get({ calendarId, eventId })).data,
      request: async (eventId, etag, requestId) => {
        await calendar.events.patch({ calendarId, eventId, conferenceDataVersion: 1, sendUpdates: 'none',
          requestBody: { conferenceData: { createRequest: { requestId, conferenceSolutionKey: { type: 'hangoutsMeet' } } } } },
        { headers: { 'If-Match': etag } });
      },
    }),
    autoRecording: link => ensureMeetAutoRecording(link),
    shareMeet: async (eventId, etag, conferenceData, description) => {
      await calendar.events.patch({ calendarId, eventId, conferenceDataVersion: 1, sendUpdates: 'none',
        requestBody: { conferenceData, ...(description === undefined ? {} : { description }) } }, { headers: { 'If-Match': etag } });
    },
    storeMeet: storeClassMeetIfMissing,
    lock: withRunLock,
  }, { courseRunId: options.courseRunId, now: options.now, dryRun: options.dryRun });
}

/** Existing sync/import callers notify this helper after committing their source data.
 * Best effort; the existing three-hour job catches interrupted/failed refreshes.
 */
const pendingCourseInfoRuns = new Set<string>();
let courseInfoRefreshTail = Promise.resolve();
export function triggerCalendarCourseInfoRefresh(courseRunId: string): void {
  if (!courseRunId || pendingCourseInfoRuns.has(courseRunId)) return;
  pendingCourseInfoRuns.add(courseRunId);
  // Imports/session gap-fill can finish hundreds of runs together. Serialize
  // their existing-event checks instead of flooding Google or the five-connection DB pool.
  courseInfoRefreshTail = courseInfoRefreshTail.then(async () => {
    try {
      const result = await syncExistingCalendarCourseInfo({ courseRunId });
      console.log('[calendar-course-info]', JSON.stringify({ courseRunId, ...result }));
    } catch { console.warn('[calendar-course-info] background refresh failed'); }
    finally { pendingCourseInfoRuns.delete(courseRunId); }
  });
}

export interface RemoveResult { status: 'ok' | 'skipped'; removed: number; errors: number; reason?: string; }

let cancellationSchema: Promise<unknown> | undefined;
function ensureCalendarCancellationSchema() {
  return cancellationSchema ||= pool.query(`
    CREATE TABLE IF NOT EXISTS course_run_calendar_cancellation (
      course_run_id uuid NOT NULL REFERENCES course_run(id) ON DELETE CASCADE,
      calendar_id text NOT NULL,
      event_id text NOT NULL,
      previous_status text NOT NULL,
      PRIMARY KEY (course_run_id, calendar_id, event_id)
    )
  `).catch(error => { cancellationSchema = undefined; throw error; });
}

export interface CalendarRestoreResult { status: 'restored' | 'review' | 'skipped'; reason?: string }

/** Restore the original Google event with a status-only patch. The app's class
 * status is already committed, and always wins over the Calendar result. */
export async function restoreClassCalendarEvents(courseRunId: string): Promise<CalendarRestoreResult> {
  try {
    const run = await loadRun(courseRunId);
    if (!run) return { status: 'skipped', reason: 'course run not found' };
    const client = await getCalendarClient();
    if (!client) return { status: 'skipped', reason: 'Google Calendar sync is disabled' };
    await ensureCalendarCancellationSchema();
    const { calendar, calendarId } = client;
    const originals = await withRunLock(run.id, async db => {
      const current = (await db.query<{ active: boolean; funded: boolean }>(`
        SELECT cr.is_deleted IS NOT TRUE AND cr.class_status IS DISTINCT FROM 'Cancelled' AS active,
               ${calendarWsqCourseSql('cr')} AS funded
          FROM course_run cr WHERE cr.id = $1`, [run.id])).rows[0];
      if (!current?.active || !current.funded) return null;
      const recorded = (await db.query<{ event_id: string; previous_status: string }>(`
        SELECT event_id, previous_status FROM course_run_calendar_cancellation
         WHERE course_run_id = $1 AND calendar_id = $2`, [run.id, calendarId])).rows;
      // Older full-class cancels cleared the native mapping. The basic writer's
      // existing class binding can still identify the previous Google event.
      let legacy: string[] = [];
      if (!recorded.length && run.course_code && run.start_date && (await db.query(
        "SELECT to_regclass('public.calendar_class_event') IS NOT NULL AS present"
      )).rows[0]?.present) {
        const key = bookingClassKey(run.course_code, run.title, run.start_date);
        legacy = (await db.query<{ event_id: string }>(`
          SELECT event_id FROM calendar_class_event
           WHERE calendar_id = $1 AND class_key = $2 AND manual_cancelled_at IS NULL`, [calendarId, key])).rows
          .map(row => row.event_id);
      }
      const seen = new Set<string>();
      const get = async (eventId: string) => calendar.events.get({ calendarId, eventId }).then(r => r.data).catch(error => {
        if ([404, 410].includes(Number(error.response?.status || error.code))) return null;
        throw error;
      });
      let restored = 0;
      let missing = 0;
      let unverified = 0;
      for (const candidate of recorded.length ? recorded : legacy.map(event_id => ({ event_id, previous_status: 'confirmed' }))) {
        try {
          let id = candidate.event_id;
          let event = await get(id);
          if (!recorded.length && event?.recurringEventId) {
            id = event.recurringEventId;
            event = await get(id);
          }
          if (seen.has(id)) continue;
          seen.add(id);
          if (!event?.start || !event.end) { missing++; continue; }
          const labels = readCalendarCourseInfo(event.description || '').courseRunId;
          if (labels.some(label => label !== run.course_run_id)) throw new Error('Calendar event now identifies a different run');
          if (!recorded.length && !labels.includes(run.course_run_id)) continue;
          if (event.status === 'cancelled') {
            if (!event.etag) throw new Error('Calendar event is missing a version');
            await calendar.events.patch({ calendarId, eventId: id, sendUpdates: 'none',
              requestBody: { status: candidate.previous_status } }, { headers: { 'If-Match': event.etag } });
            const verified = await get(id);
            if (verified?.status !== candidate.previous_status) throw new Error('Google Calendar restore readback failed');
          }
          restored++;
        } catch (error) {
          unverified++;
          console.warn('[class-restored] Google Calendar event needs review for', run.id, error);
        }
      }
      if (restored && !missing && !unverified && recorded.length) {
        await db.query(`DELETE FROM course_run_calendar_cancellation
          WHERE course_run_id = $1 AND calendar_id = $2`, [run.id, calendarId]);
      }
      return { restored, missing, unverified };
    });
    if (!originals) return { status: 'skipped', reason: 'class is inactive or managed in MMS' };
    if (originals.unverified) return { status: 'review', reason: 'Google Calendar could not verify all original class events' };
    if (originals.restored && !originals.missing) return { status: 'restored' };

    let applied = await ensureClassCalendarEvent(run.id, { restoring: true });
    let provisional = false;
    if (applied.reason === 'ssg_sessions_unavailable' || applied.reason === 'ssg_session_schedule_requires_review') {
      const booking = await loadRestoreBooking(run);
      if (booking) {
        provisional = true;
        applied = await ensureClassCalendarEvent(booking, { restoring: true });
      }
    }
    if (applied.status !== 'ok' || applied.errors || applied.reviews || applied.suppressedSessionKeys?.length || !applied.eventIds?.length) {
      return { status: 'review', reason: applied.reason || applied.reasons?.[0] || 'Google Calendar could not verify all class events' };
    }
    if (!provisional) {
      try {
        await syncClassAttendees(run.id, { addOnly: true });
        if (applied.meetLink) await storeClassMeetIfMissing(run.id, applied.meetLink);
        if (!originals.restored) await syncExistingCalendarCourseInfo({ courseRunId: run.id });
      } catch (error) {
        console.warn('[class-restored] Google Calendar enrichment failed for', run.id, error);
      }
    }
    await pool.query(`DELETE FROM course_run_calendar_cancellation
      WHERE course_run_id = $1 AND calendar_id = $2
        AND EXISTS (SELECT 1 FROM course_run cr WHERE cr.id = $1 AND cr.class_status IS DISTINCT FROM 'Cancelled')`,
    [run.id, calendarId]);
    return provisional
      ? { status: 'restored', reason: 'Google Calendar uses provisional booking dates pending SSG verification' }
      : { status: 'restored' };
  } catch (error) {
    console.error('[class-restored] Google Calendar restore failed for', courseRunId, error);
    return { status: 'review', reason: 'Google Calendar could not verify the restore' };
  }
}

async function loadRestoreBooking(run: RunMeta): Promise<BasicCalendarClass | null> {
  if (!run.course_code?.startsWith('TGS-') || !run.start_date) return null;
  if (!(await pool.query("SELECT to_regclass('public.order_intake') IS NOT NULL AS present")).rows[0]?.present) return null;
  const bookings = (await pool.query<{ buyer_email: string; end_date: string | null }>(`
    SELECT DISTINCT lower(btrim(buyer_email)) AS buyer_email, end_date::text
      FROM order_intake
     WHERE course_run_uuid = $1 AND start_date = $2::date
       AND state NOT IN ('cancelled', 'skipped')
       AND buyer_email ~ '^[^[:space:]@<>]+@[^[:space:]@<>]+[.][^[:space:]@<>]+$'
       AND length(buyer_email) <= 254
     ORDER BY end_date DESC NULLS LAST`, [run.id, run.start_date])).rows;
  if (!bookings.length) return null;
  const provisional = pendingFundedCalendar({
    courseCode: run.course_code, title: run.title, startDate: run.start_date,
    endDate: bookings[0].end_date, email: bookings[0].buyer_email,
  });
  return { ...provisional, lmsRunId: run.id, attendees: [...new Set(bookings.map(row => row.buyer_email))] };
}

/**
 * Remove all calendar events for a class (cancellation / last-learner-removed).
 *
 * Live-match based (Phase 3): removes the UNION of
 *   (a) every event in the durable mapping (by id — caught regardless of date), and
 *   (b) every event in the run's date window whose description/location carries the
 *       run id (`eventBelongsToRun`) — catches events whose map row drifted or was
 *       lost, so a cancel can't silently orphan them.
 * Preserves the mapping and prior event status for a whole funded class cancellation.
 */
export async function removeClassCalendarEvents(courseRunId: string, _opts: { reason?: string; requireCancelled?: boolean } = {}): Promise<RemoveResult> {
  const out: RemoveResult = { status: 'ok', removed: 0, errors: 0 };
  const client = await getCalendarClient();
  if (!client) return { ...out, status: 'skipped', reason: 'calendar sync disabled' };
  const run = await loadRun(courseRunId);
  if (!run) return { ...out, status: 'skipped', reason: 'course run not found' };
  const { calendar, calendarId } = client;
  await ensureCalendarCancellationSchema();

  return withRunLock(run.id, async db => {
    const state = (await db.query<{ cancelled: boolean; funded: boolean }>(`
      SELECT cr.class_status = 'Cancelled' AS cancelled, ${calendarWsqCourseSql('cr')} AS funded
        FROM course_run cr WHERE cr.id = $1`, [run.id])).rows[0];
    if (_opts.requireCancelled && !state?.cancelled) return { ...out, status: 'skipped', reason: 'class is no longer cancelled' };
    const restorable = state?.cancelled && state.funded;
    // (a) Mapped event ids — removed by id, regardless of where they now live.
    const mapped = (await db.query<{ google_event_id: string; base_event_id: string | null }>(
      `SELECT google_event_id,base_event_id FROM course_run_calendar_event WHERE course_run_id = $1`,
      [run.id]
    )).rows;
    const seriesIds = [...new Set(mapped.flatMap(row => row.base_event_id ? [row.base_event_id] : []))];
    const shared = new Set((await db.query<{ base_event_id: string }>(
      `SELECT DISTINCT base_event_id FROM course_run_calendar_event
       WHERE course_run_id <> $1 AND base_event_id = ANY($2::text[])`, [run.id, seriesIds],
    )).rows.map(row => row.base_event_id));
    const ids = new Set<string>(mapped.map(r => r.base_event_id && !shared.has(r.base_event_id) ? r.base_event_id : r.google_event_id));

    // (b) Live-match: any event in the run's window carrying the run id but NOT in
    //     the map (a drifted / orphaned event). Best-effort; falls back to (a) only.
    try {
      const dates = await sessionDates(db, run.id, run.start_date);
      const loBase = dates[0] || (run.start_date ? String(run.start_date).slice(0, 10) : null);
      const hiBase = (run.end_date ? String(run.end_date).slice(0, 10) : null) || dates[dates.length - 1] || loBase;
      if (loBase && hiBase) {
        const lo = new Date(loBase + 'T00:00:00Z'); lo.setUTCDate(lo.getUTCDate() - 1);
        const hi = new Date(hiBase + 'T00:00:00Z'); hi.setUTCDate(hi.getUTCDate() + 2);
        const events = (await calendar.events.list({ calendarId, timeMin: lo.toISOString(), timeMax: hi.toISOString(), singleEvents: true, maxResults: 250, q: run.title })).data.items || [];
        for (const e of events) {
          if (e.id && eventBelongsToRun(e, run.course_run_id)) {
            const parent = e.recurringEventId;
            ids.add(parent && seriesIds.includes(parent) && !shared.has(parent) ? parent : e.id);
          }
        }
      }
    } catch { /* fall back to mapped-only removal */ }

    for (const eventId of ids) {
      try {
        const evt = await calendar.events.get({ calendarId, eventId }).then(r => r.data).catch(error => {
          if ([404, 410].includes(Number(error.response?.status || error.code))) return null;
          throw error;
        });
        if (evt && evt.status !== 'cancelled') {
          if (restorable) {
            await db.query(`INSERT INTO course_run_calendar_cancellation (course_run_id, calendar_id, event_id, previous_status)
              VALUES ($1, $2, $3, $4) ON CONFLICT (course_run_id, calendar_id, event_id)
              DO UPDATE SET previous_status = EXCLUDED.previous_status`,
            [run.id, calendarId, eventId, evt.status === 'tentative' ? 'tentative' : 'confirmed']);
          }
          if ((evt.attendees || []).length > 0) {
            await calendar.events.patch({ calendarId, eventId, requestBody: { status: 'cancelled' }, sendUpdates: 'none' });
          } else {
            await calendar.events.delete({ calendarId, eventId, sendUpdates: 'none' });
          }
          out.removed++;
        }
        if (!restorable) await db.query(`DELETE FROM course_run_calendar_event WHERE course_run_id = $1 AND (google_event_id = $2 OR base_event_id = $2)`, [run.id, eventId]);
      } catch (e) { out.errors++; }
    }
    return out;
  });
}

export interface AttendeeSyncResult { status: 'ok' | 'skipped'; added: number; removed: number; errors: number; reason?: string; }

export async function loadClassCalendarGuests(runId: string, includeTpgTrainer: boolean) {
  await ensureClassMembershipTables();

  // Desired = confirmed learners + local trainers (+ the TPG trainer only if opted in).
  const desiredRows = await pool.query<{ email: string }>(
    `SELECT lower(btrim(au.email)) AS email
       FROM enrollment e JOIN app_user au ON au.id = e.user_id
      WHERE e.course_run_id = $1 AND ${classMemberSql('e')} AND nullif(btrim(au.email),'') IS NOT NULL
      UNION
     SELECT lower(btrim(t.trainer_email)) AS email
       FROM course_run_trainer t WHERE t.course_run_id = $1 AND nullif(btrim(t.trainer_email),'') IS NOT NULL
      UNION
     SELECT lower(btrim(cr.tpg_assigned_trainer_email)) AS email
       FROM course_run cr WHERE cr.id = $1 AND $2::boolean AND nullif(btrim(cr.tpg_assigned_trainer_email),'') IS NOT NULL`,
    [runId, includeTpgTrainer]
  );
  const desired = new Set(desiredRows.rows.map(r => r.email));
  // A booking contact remains a guest even when someone else takes the reserved seat.
  const bookings = await pool.query("SELECT to_regclass('public.tentative_class_booking') AS present");
  if (bookings.rows[0]?.present) {
    const contacts = await pool.query<{ email: string }>(
      'SELECT DISTINCT lower(btrim(contact_email)) AS email FROM tentative_class_booking WHERE course_run_uuid = $1', [runId]);
    for (const { email } of contacts.rows) if (email) desired.add(email);
  }
  // Received MMS bookings can be invited before formal SSG enrolment. An unrelated
  // native reconciliation must not remove them merely because they are not Confirmed.
  const receiptTable = (await pool.query("SELECT to_regclass('public.mms_calendar_receipt') AS present")).rows[0]?.present;
  const websiteRows = receiptTable ? (await pool.query(`SELECT receipt#>>'{person,email}' AS email,result,state,receipt->>'sourceStatus' AS source_status
    FROM mms_calendar_receipt WHERE result->>'lmsRunId'=$1`, [runId])).rows : [];
  for (const row of websiteRows) if (row.source_status === 'Received' && row.email) desired.add(row.email.toLowerCase());
  return { desired, websiteRows };
}

/**
 * Reconcile each event's attendees to the class's desired set =
 * confirmed learners + accepted trainers. Adds anyone missing; removes only
 * attendees the LMS recognizes as departed learners/trainers — never strips
 * unknown (manually-added) attendees. Patches every recurring instance.
 */
export async function syncClassAttendees(
  courseRunId: string,
  opts: { includeTpgTrainer?: boolean; addOnly?: boolean } = {}
): Promise<AttendeeSyncResult> {
  const out: AttendeeSyncResult = { status: 'ok', added: 0, removed: 0, errors: 0 };
  const client = await getCalendarClient();
  if (!client) return { ...out, status: 'skipped', reason: 'calendar sync disabled' };
  const run = await loadRun(courseRunId);
  if (!run) return { ...out, status: 'skipped', reason: 'course run not found' };
  const { calendar, calendarId } = client;
  // The TPG trainer is left out of BOTH sets by default (neither added nor removed):
  // trainers are assigned only in the LMS (course_run_trainer), and on classes filled
  // by the old 02:00 auto-assign TPG still holds an unconfirmed approved-list #1,
  // which this sync used to add to the event. includeTpgTrainer:true restores it.
  const tpg = opts.includeTpgTrainer === true;
  const { desired, websiteRows } = await loadClassCalendarGuests(run.id, tpg);

  // Known LMS-managed emails (any enrollment status + any current/invited trainer)
  // — only these may be removed if not desired; everyone else on the event is left
  // alone. trainer_invitation is included so a trainer who was REMOVED (their
  // course_run_trainer row is hard-deleted, e.g. on Unconfirm or remove-trainer)
  // is still recognized as departed and dropped from the event.
  const knownRows = await pool.query<{ email: string }>(
    `SELECT lower(btrim(au.email)) AS email FROM enrollment e JOIN app_user au ON au.id=e.user_id WHERE e.course_run_id=$1 AND nullif(btrim(au.email),'') IS NOT NULL
     UNION SELECT lower(btrim(t.trainer_email)) FROM course_run_trainer t WHERE t.course_run_id=$1 AND nullif(btrim(t.trainer_email),'') IS NOT NULL
     UNION SELECT lower(btrim(ti.trainer_email)) FROM trainer_invitation ti WHERE ti.course_run_id=$1 AND nullif(btrim(ti.trainer_email),'') IS NOT NULL
     UNION SELECT lower(btrim(cr.tpg_assigned_trainer_email)) FROM course_run cr WHERE cr.id=$1 AND $2::boolean AND nullif(btrim(cr.tpg_assigned_trainer_email),'') IS NOT NULL
     -- Learners who MOVED to another current/upcoming run of the same course: their
     -- enrolment row no longer points here, so without this they'd never be dropped
     -- from this event (and admins' manual removals didn't stick). They're only
     -- removed when not also Confirmed in this run (the desired set wins).
     UNION SELECT lower(btrim(au.email)) FROM enrollment e
             JOIN app_user au ON au.id = e.user_id
             JOIN course_run cr2 ON cr2.id = e.course_run_id
            WHERE cr2.course_id = (SELECT course_id FROM course_run WHERE id = $1)
              AND cr2.id <> $1 AND e.enrolment_status = 'Confirmed'
              AND cr2.end_date >= (NOW() AT TIME ZONE 'Asia/Singapore')::date
              AND nullif(btrim(au.email),'') IS NOT NULL`,
    [run.id, tpg]
  );
  const known = new Set(knownRows.rows.map(r => r.email));
  for (const row of websiteRows) for (const address of row.result?.managedEmails || []) known.add(address.toLowerCase());

  return withRunLock(run.id, async () => {
    const eventIds = (await pool.query<{ google_event_id: string }>(
      `SELECT google_event_id FROM course_run_calendar_event WHERE course_run_id = $1`, [run.id]
    )).rows.map(r => r.google_event_id);

    for (const eventId of eventIds) {
      try {
        const evt = await calendar.events.get({ calendarId, eventId }).then(r => r.data).catch(() => null);
        if (!evt || evt.status === 'cancelled') continue;
        const current = evt.attendees || [];
        const currentEmails = new Set(current.map(a => (a.email || '').toLowerCase()));

        const toAdd = [...desired].filter(e => !currentEmails.has(e));
        // Keep attendees that are still desired OR are unknown (externally-added).
        // This drops only known-LMS emails that are no longer desired (departed).
        const kept = current.filter(a => {
          const em = (a.email || '').toLowerCase();
          return opts.addOnly || desired.has(em) || !known.has(em);
        });
        const removedCount = current.length - kept.length;
        if (toAdd.length === 0 && removedCount === 0) continue; // no change

        const next: calendar_v3.Schema$EventAttendee[] = [...kept];
        for (const email of toAdd) next.push({ email, responseStatus: 'needsAction' });

        await calendar.events.patch({ calendarId, eventId, requestBody: { attendees: next }, sendUpdates: 'none' });
        out.added += toAdd.length;
        out.removed += removedCount;
      } catch (e) { out.errors++; }
    }
    return out;
  });
}
