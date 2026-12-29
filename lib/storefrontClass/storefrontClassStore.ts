import type { PoolClient } from 'pg';
import pool from '../db';
import { getCalendarClient, type CalendarClient } from '../calendar/calendarClient';
import { writeStorefrontClassCalendar, type StorefrontCalendarState } from './storefrontClassGoogle';
import { STOREFRONT_CLASS_SCHEMA_SQL, type StorefrontClass } from './storefrontClassRule';

/**
 * The non-WSQ storefront classes on the LMS Admin Calendar: table `storefront_class`, twin of
 * database/migrations/storefront_class.sql, created on first use. Rule: ./storefrontClassRule.ts.
 * The Admin Calendar record is saved first; Google Calendar follows, under the class's own lock.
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
  status: string; version: string; event_ids: Record<string, string>; guests: string[];
  meet_link: string | null; meet_setup: string | null; calendar_ok: boolean | null; calendar_note: string | null;
}
const stateOf = (r: StoredRow): StorefrontCalendarState => ({
  eventIds: r.event_ids || {}, guests: r.guests || [], meetLink: r.meet_link || '', meetSetup: r.meet_setup || '',
});
const answerOf = (r: StoredRow): StorefrontCalendarAnswer => ({
  ok: r.calendar_ok !== false, note: r.calendar_note || '', eventIds: r.event_ids || {}, meetLink: r.meet_link || '',
});

const readRow = async (db: PoolClient, site: string, runId: number): Promise<StoredRow | null> => (await db.query<StoredRow>(
  `SELECT status, version::text AS version, event_ids, guests, meet_link, meet_setup, calendar_ok, calendar_note
     FROM storefront_class WHERE site = $1 AND run_id = $2`, [site, runId])).rows[0] || null;

/** Puts the class on the Admin Calendar as the storefront sent it, then on Google Calendar. */
export async function saveStorefrontClass(c: StorefrontClass, google: () => Promise<CalendarClient | null> = getCalendarClient): Promise<StorefrontSaveResult> {
  return withClassLock(c.site, c.runId, async (db) => {
    const held = await readRow(db, c.site, c.runId);
    if (held && Number(held.version) > c.version) return { stale: true, calendar: { ...answerOf(held), skipped: true } };
    const { eventIds: _ids, departed: _departed, ...snapshot } = c;
    // A run id used again after its class was removed is a new class: it starts without events.
    await db.query(
      `INSERT INTO storefront_class (site, run_id, class_id, course_code, start_date, end_date, snapshot, version)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
       ON CONFLICT (site, run_id) DO UPDATE SET
         class_id = EXCLUDED.class_id, course_code = EXCLUDED.course_code, start_date = EXCLUDED.start_date,
         end_date = EXCLUDED.end_date, snapshot = EXCLUDED.snapshot, version = EXCLUDED.version, status = 'active',
         event_ids = CASE WHEN storefront_class.status = 'removed' THEN '{}'::jsonb ELSE storefront_class.event_ids END,
         guests = CASE WHEN storefront_class.status = 'removed' THEN '[]'::jsonb ELSE storefront_class.guests END,
         meet_link = CASE WHEN storefront_class.status = 'removed' THEN NULL ELSE storefront_class.meet_link END,
         meet_setup = CASE WHEN storefront_class.status = 'removed' THEN NULL ELSE storefront_class.meet_setup END,
         updated_at = NOW()`,
      [c.site, c.runId, c.classId, c.courseCode, c.days[0], c.days[c.days.length - 1], JSON.stringify(snapshot), c.version]);
    const row = (await readRow(db, c.site, c.runId))!;
    const client = await google().catch((e) => { console.error('[storefront-class] Google sign-in failed', e?.message || e); return undefined; });
    if (client === null) {
      await saveCalendar(db, c, stateOf(row), true, OFF);
      return { stale: false, calendar: { ...answerOf(row), ok: true, skipped: true, note: OFF } };
    }
    if (client === undefined) {
      const note = 'Google Calendar: the sign-in failed';
      await saveCalendar(db, c, stateOf(row), false, note);
      return { stale: false, calendar: { ...answerOf(row), ok: false, note } };
    }
    const r = await writeStorefrontClassCalendar(c, stateOf(row), client);
    const note = r.notes.join('. ').slice(0, 1000);
    await saveCalendar(db, c, r, r.ok, note);
    if (!r.ok) console.error(`[storefront-class] ${c.classId}: ${note}`);
    return { stale: false, calendar: { ok: r.ok, note, eventIds: r.eventIds, meetLink: r.meetLink } };
  });
}

const saveCalendar = (db: PoolClient, key: { site: string; runId: number }, s: StorefrontCalendarState, ok: boolean, note: string) => db.query(
  `UPDATE storefront_class SET event_ids = $3::jsonb, guests = $4::jsonb, meet_link = $5, meet_setup = $6,
          calendar_ok = $7, calendar_note = $8, calendar_at = NOW()
    WHERE site = $1 AND run_id = $2`,
  [key.site, key.runId, JSON.stringify(s.eventIds), JSON.stringify(s.guests), s.meetLink || null, s.meetSetup || null, ok, note]);

/** The storefront removed the class: off the Admin Calendar, and its events off Google Calendar. */
export async function removeStorefrontClass(
  key: { site: string; runId: number; classId: string; version: number; eventIds: string[] },
  google: () => Promise<CalendarClient | null> = getCalendarClient,
): Promise<StorefrontSaveResult> {
  return withClassLock(key.site, key.runId, async (db) => {
    const held = await readRow(db, key.site, key.runId);
    if (held && Number(held.version) > key.version) return { stale: true, calendar: { ...answerOf(held), skipped: true } };
    await db.query(`UPDATE storefront_class SET status = 'removed', version = $3, updated_at = NOW() WHERE site = $1 AND run_id = $2`,
      [key.site, key.runId, key.version]);
    const ids = new Set([...Object.values(held?.event_ids || {}), ...key.eventIds]);
    const left: Record<string, string> = {};
    let ok = true, note = OFF;
    try {
      const client = ids.size ? await google() : null;
      if (client) {
        for (const eventId of ids) {
          try { await client.calendar.events.delete({ calendarId: client.calendarId, eventId, sendUpdates: 'none' }); }
          catch (e: any) {
            if (![404, 410].includes(Number(e?.code ?? e?.response?.status))) { left[`left-${Object.keys(left).length}`] = eventId; note = String(e?.message || e); }
          }
        }
        ok = !Object.keys(left).length;
        if (ok) note = 'Off Google Calendar';
      } else if (!ids.size) note = 'It had no events on Google Calendar';
    } catch (e: any) { ok = false; note = `Google Calendar: ${e?.message || e}`; Object.assign(left, held?.event_ids || {}); }
    if (held) await saveCalendar(db, key, { eventIds: left, guests: [], meetLink: '', meetSetup: '' }, ok, note.slice(0, 1000));
    return { stale: false, calendar: { ok, note, eventIds: {}, meetLink: '' } };
  });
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
