import { patchCalendarStatus } from '../calendar/manualStatusCalendar';
import { readCalendarCourseInfo } from '../calendar/courseInfoDescription';
import type { PoolClient } from 'pg';
import pool from '../db';
import { getCalendarClient } from '../calendar/calendarClient';
import { ensureCalendarStatusQueue, flushCalendarStatus } from '../calendar/googleCalendarWriter';
import { writeStorefrontClassCalendar, type StorefrontCalendarState } from './storefrontClassGoogle';
import { STOREFRONT_CLASS_SCHEMA_SQL, type StorefrontClass } from './storefrontClassRule';

/**
 * The non-WSQ storefront classes on the LMS Admin Calendar: table `storefront_class`, twin of
 * database/migrations/storefront_class.sql, created on first use. Rule: ./storefrontClassRule.ts.
 * Only a saved Admin Calendar change authorizes the shared writer to update Google Calendar.
 */

let ready: Promise<void> | null = null;
export function ensureStorefrontClassTable(): Promise<void> {
  if (!ready) {
    ready = pool.query(STOREFRONT_CLASS_SCHEMA_SQL).then(() => undefined).catch((e) => { ready = null; throw e; });
  }
  return ready;
}

export interface StorefrontCalendarAnswer {
  /** false = not on Google Calendar as it should be: send the class again later. */
  ok: boolean;
  /** Google was not asked (writing is off, or an older copy came in): eventIds and meetLink say nothing. */
  skipped?: boolean;
  note: string;
  eventIds: Record<string, string>;
  meetLink: string;
}
export interface StorefrontSaveResult {
  /** An older copy than the one held: nothing was changed. */
  stale: boolean;
  calendar: StorefrontCalendarAnswer;
}

const OFF = 'Google Calendar writing is off here';

async function withClassLock<T>(site: string, runId: number, work: (db: PoolClient) => Promise<T>): Promise<T> {
  await ensureStorefrontClassTable();
  await ensureCalendarStatusQueue();
  const lock = `storefront-class:${site}:${runId}`;
  const db = await pool.connect();
  try {
    await db.query('SELECT pg_advisory_lock(hashtext($1))', [lock]);
    return await work(db);
  } finally {
    await db.query('SELECT pg_advisory_unlock(hashtext($1))', [lock]).catch(() => {});
    db.release();
  }
}

interface StoredRow {
  snapshot: StorefrontClass; cancelled_events: Record<string, string>;
  status: string; version: string; event_ids: Record<string, string>; guests: string[];
  meet_link: string | null; meet_setup: string | null; calendar_ok: boolean | null; calendar_note: string | null;
}
const stateOf = (r: StoredRow): StorefrontCalendarState => ({
  eventIds: r.event_ids || {}, guests: r.guests || [], meetLink: r.meet_link || '', meetSetup: r.meet_setup || '',
});
const answerOf = (r: StoredRow): StorefrontCalendarAnswer => ({
  ok: r.calendar_ok !== false, note: r.calendar_note || '', eventIds: r.event_ids || {}, meetLink: r.meet_link || '',
});

const readRow = async (db: Pick<PoolClient, 'query'>, site: string, runId: number): Promise<StoredRow | null> => (await db.query<StoredRow>(
  `SELECT snapshot, cancelled_events, status, version::text AS version, event_ids, guests, meet_link, meet_setup, calendar_ok, calendar_note
     FROM storefront_class WHERE site = $1 AND run_id = $2`, [site, runId])).rows[0] || null;

/** Save the storefront snapshot and dispatch any display change. */
export async function saveStorefrontClass(c: StorefrontClass): Promise<StorefrontSaveResult> {
  const saved = await withClassLock(c.site, c.runId, async (db) => {
    const held = await readRow(db, c.site, c.runId);
    if (held && Number(held.version) > c.version) return { stale: true, calendar: { ...answerOf(held), skipped: true } };
    const { eventIds: _ids, departed: _departed, ...snapshot } = c;
    // A run id used again after its class was removed is a new class: it starts without events.
    await db.query(
      `INSERT INTO storefront_class (site, run_id, class_id, course_code, start_date, end_date, snapshot, version, event_ids)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb)
       ON CONFLICT (site, run_id) DO UPDATE SET
         class_id = EXCLUDED.class_id, course_code = EXCLUDED.course_code, start_date = EXCLUDED.start_date,
         end_date = EXCLUDED.end_date, snapshot = EXCLUDED.snapshot, version = EXCLUDED.version, status = 'active',
         event_ids = CASE WHEN storefront_class.status = 'removed' THEN '{}'::jsonb ELSE storefront_class.event_ids END,
         cancelled_events = CASE WHEN storefront_class.status = 'removed' THEN '{}'::jsonb ELSE storefront_class.cancelled_events END,
         guests = CASE WHEN storefront_class.status = 'removed' THEN '[]'::jsonb ELSE storefront_class.guests END,
         meet_link = CASE WHEN storefront_class.status = 'removed' THEN NULL ELSE storefront_class.meet_link END,
         meet_setup = CASE WHEN storefront_class.status = 'removed' THEN NULL ELSE storefront_class.meet_setup END,
         updated_at = NOW()`,
      [c.site, c.runId, c.classId, c.courseCode, c.days[0], c.days[c.days.length - 1], JSON.stringify(snapshot), c.version, JSON.stringify(c.eventIds)]);
    const row = (await readRow(db, c.site, c.runId))!;
    const changed = !held || savedStatus(held) !== savedStatus(row) || Number(held.version) !== c.version || JSON.stringify(held.snapshot) !== JSON.stringify(row.snapshot);
    return { stale: false, calendar: { ...answerOf(row), skipped: !changed } };
  });
  return afterSave(c.site, c.runId, saved);
}

const saveCalendar = (db: PoolClient, key: { site: string; runId: number }, s: StorefrontCalendarState, ok: boolean, note: string) => db.query(
  `UPDATE storefront_class SET event_ids = $3::jsonb, guests = $4::jsonb, meet_link = $5, meet_setup = $6,
          calendar_ok = $7, calendar_note = $8, calendar_at = NOW()
    WHERE site = $1 AND run_id = $2`,
  [key.site, key.runId, JSON.stringify(s.eventIds), JSON.stringify(s.guests), s.meetLink || null, s.meetSetup || null, ok, note]);

/** The storefront removed the class: off the Admin Calendar, and its events off Google Calendar. */
export async function removeStorefrontClass(
  key: { site: string; runId: number; classId: string; version: number; eventIds: string[] },
): Promise<StorefrontSaveResult> {
  const saved = await withClassLock(key.site, key.runId, async (db) => {
    const held = await readRow(db, key.site, key.runId);
    if (held && Number(held.version) > key.version) return { stale: true, calendar: { ...answerOf(held), skipped: true } };
    await db.query(`UPDATE storefront_class SET status = 'removed', version = $3, updated_at = NOW() WHERE site = $1 AND run_id = $2`,
      [key.site, key.runId, key.version]);
    return { stale: false, calendar: { ok: true, note: '', eventIds: {}, meetLink: '',
      skipped: !held || held.status === 'removed' } };
  });
  return afterSave(key.site, key.runId, saved);
}

/** Status delivery shares the storefront lock with snapshot saves. */
export async function syncStoredStorefrontStatus(key: string, status: string) {
  const split = key.lastIndexOf(':');
  const site = key.slice('storefront:'.length, split);
  const runId = Number(key.slice(split + 1));
  return withClassLock(site, runId, async db => {
    const row = await readRow(db, site, runId);
    if (!row || savedStatus(row) !== status) return { status: 'unchanged' };
    const client = await getCalendarClient(key);
    if (!client) return { status: 'skipped', reason: OFF };
    const state = stateOf(row);
    const c = { ...row.snapshot, site, runId, eventIds: state.eventIds, departed: [] };
    const ownedEvent = async (eventId: string) => {
      const event = (await client.calendar.events.get({ calendarId: client.calendarId, eventId })).data;
      const owner = event.extendedProperties?.private?.mmsClassId;
      const labels = readCalendarCourseInfo(event.description || '').mmsClassId;
      if ((owner && owner !== c.classId) || labels.some(id => id !== c.classId)
          || (!owner && !labels.includes(c.classId))) return null;
      return event;
    };
    if (status === 'Removed') {
      for (const [day, eventId] of Object.entries(state.eventIds)) {
        try {
          const event = await ownedEvent(eventId);
          if (!event?.etag) continue;
          await client.calendar.events.removeEvent({ calendarId: client.calendarId, eventId, sendUpdates: 'none' },
            { headers: { 'If-Match': event.etag } });
        } catch (error: any) {
          if (![404, 410].includes(Number(error.code || error.response?.status))) continue;
        }
        delete state.eventIds[day];
      }
      const ok = !Object.keys(state.eventIds).length;
      await saveCalendar(db, c, state, ok, ok ? 'Off Google Calendar' : 'Review remaining events.');
      return { status: ok ? 'removed' : 'review' };
    }
    // Keep the original status until readback succeeds. A cancellation outside
    // this writer is never silently reversed.
    const originals: Record<string, string> = row.cancelled_events || {};
    if (status === 'Cancelled' || Object.keys(originals).length) {
      const cancelling = status === 'Cancelled';
      const ids = cancelling ? Object.values(state.eventIds) : Object.keys(originals);
      for (const eventId of new Set(ids)) {
        const event = await ownedEvent(eventId);
        if (!event) return { status: 'review', reason: 'Check the storefront event identity.' };
        if (cancelling && event.status !== 'cancelled') {
          originals[eventId] = event.status === 'tentative' ? 'tentative' : 'confirmed';
          await db.query('UPDATE storefront_class SET cancelled_events = $3::jsonb WHERE site = $1 AND run_id = $2',
            [site, runId, JSON.stringify(originals)]);
          await patchCalendarStatus(client, eventId, event.etag, 'cancelled');
        } else if (!cancelling && event.status === 'cancelled') {
          await patchCalendarStatus(client, eventId, event.etag, originals[eventId]);
        }
      }
      if (cancelling) return { status: 'removed' };
      await db.query("UPDATE storefront_class SET cancelled_events = '{}'::jsonb WHERE site = $1 AND run_id = $2", [site, runId]);
      return { status: 'restored' };
    }
    const r = await writeStorefrontClassCalendar(c, state, client);
    const note = r.notes.join('. ').slice(0, 1000);
    await saveCalendar(db, c, r, r.ok, note);
    return { status: r.ok ? 'synced' : 'review', reason: note };
  });
}

const savedStatus = (r: StoredRow) => r.status === 'removed' ? 'Removed' :
  r.snapshot.cancelled ? 'Cancelled' : r.snapshot.confirmed ? 'Confirmed' : 'Pending';

async function afterSave(site: string, runId: number, saved: StorefrontSaveResult): Promise<StorefrontSaveResult> {
  if (saved.stale || saved.calendar.skipped) return saved;
  const report = await flushCalendarStatus('storefront:' + site + ':' + runId);
  const row = await readRow(pool, site, runId);
  const calendar = row ? answerOf(row) : saved.calendar;
  if (report.status === 'skipped') return { stale: false, calendar: { ...calendar, skipped: true, note: OFF } };
  if (report.status === 'review') return { stale: false, calendar: { ...calendar, ok: false, note: report.reason || 'Check Google Calendar.' } };
  return { stale: false, calendar };
}

export interface StorefrontClassView extends Omit<StorefrontClass, 'eventIds' | 'departed'> {
  calendar: { ok: boolean; note: string };
}

const view = (r: any): StorefrontClassView => ({
  ...r.snapshot, meetLink: r.meet_link || r.snapshot.meetLink || '',
  calendar: { ok: r.calendar_ok !== false, note: r.calendar_note || '' },
});

/** The classes with a day from `start` to before `end` (YYYY-MM-DD). */
export async function listStorefrontClasses(start: string, end: string): Promise<StorefrontClassView[]> {
  await ensureStorefrontClassTable();
  return (await pool.query(
    `SELECT snapshot, meet_link, calendar_ok, calendar_note FROM storefront_class
      WHERE status = 'active' AND start_date < $2::date AND end_date >= $1::date ORDER BY start_date, run_id`, [start, end])).rows.map(view);
}

export async function getStorefrontClass(site: string, runId: number): Promise<StorefrontClassView | null> {
  await ensureStorefrontClassTable();
  const r = (await pool.query(
    `SELECT snapshot, meet_link, calendar_ok, calendar_note FROM storefront_class
      WHERE site = $1 AND run_id = $2 AND status = 'active'`, [site, runId])).rows[0];
  return r ? view(r) : null;
}
