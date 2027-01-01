import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { calendar_v3 } from 'googleapis';
import type { PoolClient } from 'pg';
import pool from '../db';
import type { Change, Applied } from './adminCalendarProjection';
import { calendarWritesAllowed } from './calendarGuard';
import type { CalendarReport } from './manualStatusCalendar';
import type { BookingStatusChange } from '../class/classStatusRules';
import { STOREFRONT_CLASS_SCHEMA_SQL } from '../storefrontClass/storefrontClassRule';

type Events = calendar_v3.Resource$Events;
type Options = { headers?: Record<string, string> };
export type EventReader = Pick<Events, 'get' | 'list' | 'instances'>;
export interface CalendarEvents extends EventReader {
  applyPatch(params: calendar_v3.Params$Resource$Events$Patch, options?: Options): Promise<{ data: calendar_v3.Schema$Event }>;
  createEvent(params: calendar_v3.Params$Resource$Events$Insert): Promise<{ data: calendar_v3.Schema$Event }>;
  removeEvent(params: calendar_v3.Params$Resource$Events$Delete, options?: Options): Promise<unknown>;
}
export interface CalendarClient { calendar: { events: CalendarEvents }; calendarId: string }

interface Scope { applied?: Applied; revisit?: boolean; change: Change; db: PoolClient; open: boolean; client?: Promise<CalendarClient | null> }
const active = new AsyncLocalStorage<Scope>();

// Keep the raw SDK private. Even a retained reference cannot write after the dispatch ends.
export async function calendarReader(auth: calendar_v3.Options['auth']) {
  return { events: readMethods(await eventResource(auth)) };
}
async function eventResource(auth: calendar_v3.Options['auth']) {
  const { google } = await import('googleapis');
  return google.calendar({ version: 'v3', auth }).events;
}
function readMethods(events: Events): EventReader {
  return { get: events.get.bind(events), list: events.list.bind(events), instances: events.instances.bind(events) };
}

async function connect(scope?: Scope): Promise<CalendarClient | null> {
  const { calendarConnection } = await import('./calendarClient');
  const connection = await calendarConnection();
  if (!connection) return null;
  const { calendarId, auth } = connection;
  const events = await eventResource(auth);
  const authorize = async (target?: string) => {
    if (!scope?.open || scope !== active.getStore() || !calendarWritesAllowed() || target !== calendarId)
      throw new Error('A committed Admin Calendar change is required');
    const { class_key, revision } = scope.change;
    const current = await scope.db.query(
      'SELECT 1 FROM admin_calendar_status_queue WHERE class_key = $1 AND revision = $2', [class_key, revision]);
    if (!current.rowCount) throw new Error('Admin Calendar changed during sync');
  };
  return { calendarId, calendar: { events: {
    ...readMethods(events),
    async applyPatch(params, options) {
      await authorize(params.calendarId);
      return events.patch({ ...params, sendUpdates: 'none' }, options);
    },
    async createEvent(params) {
      await authorize(params.calendarId);
      return events.insert({ ...params, sendUpdates: 'none' });
    },
    async removeEvent(params, options) {
      await authorize(params.calendarId);
      return events.delete({ ...params, sendUpdates: 'none' }, options);
    },
  } } };
}

export const getCalendarReadClient = () => connect();
export async function getCalendarClient(key: string): Promise<CalendarClient | null> {
  const scope = active.getStore();
  if (!scope?.open || key !== scope.change.class_key || !calendarWritesAllowed()) return null;
  return scope.client ??= connect(scope);
}

async function dispatch(scope: Scope): Promise<CalendarReport> {
  const { change, db } = scope;
  const { class_key: key, previous_status: previous, saved_status: status } = change;
  if (!change.details_changed && previous === status) return unchanged;
  // Next's server bundle can return promises for modules with async dependencies.
  const { readProjection } = await require('./adminCalendarProjection') as typeof import('./adminCalendarProjection');
  // Explicit cancellation and reopening use the durable original binding, even
  // when a cancelled run no longer appears in the active schedule.
  if (previous !== status && !key.startsWith('storefront:') &&
      (key.startsWith('class:') || status === 'Cancelled' || previous === 'Cancelled')) {
    let report: CalendarReport;
    if (key.startsWith('class:')) {
      if (!change.booking_start) return { status: 'review', reason: 'Missing booking date.' };
      const { syncBookingStatusCalendar } = await import('./bookingStatusCalendar');
      report = await syncBookingStatusCalendar({ bookingKey: key, startDate: change.booking_start,
        expected: previous, status, confirmed: true } as BookingStatusChange);
    } else {
      if (previous === 'Cancelled' && status !== 'Cancelled') {
        const visible = await readProjection(change);
        if (!visible?.rows.length || visible.snapshot.status === 'Cancelled') return unchanged;
      }
      const { applyRunStatus } = await import('./triggerClassCalendarSync');
      report = await applyRunStatus(key, previous, status);
    }
    if (report.status === 'restored' || report.status === 'synced') scope.revisit = true;
    if (report.status === 'removed') {
      await db.query("UPDATE admin_calendar_applied SET snapshot=snapshot - 'digest' WHERE class_key=$1", [key]);
    }
    return report;
  }
  const p = await readProjection(change);
  if (!p) return unchanged;
  if (key !== p.key) {
    // Orders may arrive before a course_run exists. Resolve them through the
    // Admin Calendar matcher and let only the canonical class key authorize writes.
    await db.query(`INSERT INTO admin_calendar_status_queue AS q
      (class_key,transaction_id,previous_status,saved_status,booking_start,membership_change,details_changed,previous_guests)
      SELECT $1,txid_current(),$2,$2,$3,true,true,previous_guests FROM admin_calendar_status_queue
      WHERE class_key=$4 AND revision=$5
      ON CONFLICT (class_key) DO UPDATE SET revision=DEFAULT, membership_change=true,
        details_changed=true, previous_guests=ARRAY(SELECT DISTINCT unnest(q.previous_guests || EXCLUDED.previous_guests)),
        due_at=now(), attempts=0, last_result=NULL`,
      [p.key,p.stored,p.start,key,change.revision]);
    return unchanged;
  }
  const identity = p.snapshot.identity;
  const prior = (await db.query<{snapshot: Applied}>(`SELECT snapshot FROM admin_calendar_applied
    WHERE class_key=$1 OR class_key=$2 ORDER BY (class_key=$1) DESC LIMIT 1`, [key,identity || key])).rows[0]?.snapshot;
  if (!prior && key.startsWith('storefront:') && p.snapshot.status === 'hidden') return unchanged;
  if (prior?.digest === p.snapshot.digest) return unchanged;
  if (!p.rows.length && p.snapshot.status === 'hidden' && !p.mayRemove) return unchanged;
  const client = await getCalendarClient(key);
  if (!client) return { status: 'skipped', reason: 'Calendar sync disabled.' };
  if (prior?.calendarId && prior.calendarId !== client.calendarId)
    return { status: 'review', reason: 'Calendar destination changed. Check the class binding.' };
  p.snapshot.calendarId = client.calendarId;
  if (p.snapshot.status === 'hidden' && prior) {
    // Retain the previous managed addresses for reconciliation on reactivation.
    p.snapshot.guests = prior.guests;
    p.snapshot.identity = prior.identity;
  } else if (p.snapshot.status === 'hidden') p.snapshot.guests = change.previous_guests;
  let report: CalendarReport;
  if (key.startsWith('storefront:')) {
    const { syncStoredStorefrontStatus } = await import('../storefrontClass/storefrontClassStore');
    report = await syncStoredStorefrontStatus(key, p.stored);
  } else if (p.snapshot.status === 'Cancelled') {
    // A receipt replay cannot reopen a cancelled booking.
    return unchanged;
  } else {
    const { syncDisplay } = await require('./calendarDisplaySync') as typeof import('./calendarDisplaySync');
    report = await syncDisplay(p,prior,client,change.previous_guests);
  }
  if (report.status === 'restored' && p.rows.length) scope.revisit = true;
  if (report.status === 'synced' || report.status === 'restored' || report.status === 'removed') {
    scope.applied = p.snapshot;
  }
  return report;
}

const unchanged = { status: 'unchanged' };
// Bound worker connections during bulk enrolment imports. The queue remains
// durable when request callbacks outpace delivery.
let inFlight = 0;
/** The only input is a key. Neither a caller nor a timer can invent a transition. */
export async function flushCalendarStatus(key: string): Promise<CalendarReport> {
  if (!calendarWritesAllowed()) return { status: 'skipped', reason: 'Calendar writes disabled.' };
  if (inFlight >= 4) return { status: 'unchanged', reason: 'Queued for processing.' };
  inFlight++;
  let db: PoolClient | undefined;
  let locked = false;
  const lock = 'calendar-status:' + key;
  try {
    db = await pool.connect();
    locked = (await db.query('SELECT pg_try_advisory_lock(hashtext($1)) AS acquired', [lock])).rows[0].acquired;
    if (!locked) return { status: 'unchanged', reason: 'A change is already being processed.' };
    const change = (await db.query<Change>(`SELECT class_key, revision, previous_status, saved_status,
      booking_start::text AS booking_start, booking_identity, membership_change, details_changed, previous_guests FROM admin_calendar_status_queue
      WHERE class_key = $1 AND attempts < 4 AND due_at <= now()`, [key])).rows[0];
    if (!change) return unchanged;
    const scope: Scope = { change, db, open: true };
    let report: CalendarReport;
    try {
      report = await active.run(scope, () => dispatch(scope));
    } catch (error) {
      console.warn('[calendar-display] Projection failed', key, error instanceof Error ? error.name : 'unknown');
      report = { status: 'review', reason: 'The saved change could not be applied to Google Calendar.' };
    } finally {
      scope.open = false;
    }
    // A concurrent edit replaces the revision. Never acknowledge or delay its work.
    if (report.status === 'review') {
      await db.query(`UPDATE admin_calendar_status_queue SET attempts = attempts + 1,
        due_at = now() + interval '1 minute' * power(4, attempts), last_result = $3
        WHERE class_key = $1 AND revision = $2`, [key, change.revision, report.reason || 'Review required']);
      console.warn('[calendar-status] Review required', key, change.revision);
    } else if (scope.revisit) {
      // An original event was restored. Recheck its current roster, even when
      // the registration and reopen committed together.
      await db.query(`WITH pending AS (
        UPDATE admin_calendar_status_queue SET previous_status=saved_status, revision=DEFAULT,
          details_changed=true, attempts=0, due_at=now() WHERE class_key=$1 AND revision=$2 RETURNING class_key)
        UPDATE admin_calendar_applied SET snapshot=snapshot - 'digest' WHERE class_key IN (SELECT class_key FROM pending)`,
        [key,change.revision]);
    } else {
      await db.query(`WITH delivered AS (
        DELETE FROM admin_calendar_status_queue WHERE class_key=$1 AND revision=$2 RETURNING class_key)
        INSERT INTO admin_calendar_applied(class_key,snapshot)
          SELECT class_key,$3::jsonb FROM delivered WHERE $3::jsonb IS NOT NULL
          ON CONFLICT(class_key) DO UPDATE SET snapshot=EXCLUDED.snapshot,applied_at=now()`,
        [key,change.revision,scope.applied ? JSON.stringify(scope.applied) : null]);
    }
    return report;
  } catch (error) {
    console.error('[calendar-status] Dispatch failed', key, error instanceof Error ? error.name : 'unknown');
    return { status: 'review', reason: 'Check the saved class in Admin Calendar.' };
  } finally {
    inFlight--;
    if (db) {
      let destroy = false;
      if (locked) await db.query('SELECT pg_advisory_unlock(hashtext($1))', [lock]).catch(() => { destroy = true; });
      db.release(destroy);
    }
  }
}

let schema: Promise<void> | undefined;
export function ensureCalendarStatusQueue() {
  return schema ??= (async () => {
    const installed = await pool.query("SELECT to_regclass('public.admin_calendar_recheck') AS present");
    if (installed.rows[0]?.present) { await pool.query('SELECT public.install_admin_calendar_watchers()'); return; }
    const sql = await readFile(path.join(process.cwd(), 'database/migrations/admin_calendar_status_queue.sql'), 'utf8');
    await pool.query("SET LOCAL lock_timeout = '5s'; SELECT pg_advisory_xact_lock(hashtext('calendar-status-schema'));" +
      STOREFRONT_CLASS_SCHEMA_SQL + sql);
  })().catch(error => { schema = undefined; throw error; });
}

// Database triggers also run for automatic changes without a TMS request callback.
// Inspect only committed queue rows, never scan Google or the class inventory.
export async function drainCalendarStatusQueue() {
  const { rows } = await pool.query<{ class_key: string }>(`SELECT class_key FROM admin_calendar_status_queue
    WHERE attempts < 4 AND due_at <= now() ORDER BY attempts, revision LIMIT 25`);
  for (const row of rows) await flushCalendarStatus(row.class_key);
}

let started = false;
export function startCalendarStatusWorker() {
  if (started || !calendarWritesAllowed()) return;
  started = true;
  let nextCheck = 0;
  let nextAlert = Date.now() + 2 * 60000;
  const tick = async () => {
    try {
      await ensureCalendarStatusQueue();
      if (Date.now() >= nextCheck) {
        await pool.query('SELECT public.install_admin_calendar_watchers()');
        nextCheck = Date.now() + 60000;
      }
      await drainCalendarStatusQueue();
      if (Date.now() >= nextAlert) {
        nextAlert = Date.now() + 10 * 60000;
        // A change that failed every try waits for staff: tell them (once a day for each class).
        const { alertStuckCalendarUpdates } = await import('./stuckCalendarAlert');
        await alertStuckCalendarUpdates().catch(error =>
          console.warn('[calendar-status] Alert failed', error instanceof Error ? error.message : 'unknown'));
      }
    } catch (error) {
      console.error('[calendar-status] Queue unavailable', error instanceof Error ? error.message : 'unknown');
    } finally {
      setTimeout(tick, 15000).unref();
    }
  };
  void tick();
}
