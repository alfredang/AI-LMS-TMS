/**
 * Builds the indexes the calendar rule needs (2026-12-17): the list and the reason are in
 * lib/calendar/calendarIndexRule.ts, the twin migration is
 * database/migrations/calendar_query_indexes.sql. Migrations do not run on deploy, so the app
 * creates the indexes itself the first time a calendar is read.
 *
 * Built CONCURRENTLY through ensureIndex (lib/dbSchemaGuard.ts), which looks in the catalog
 * first and never queues the site behind a lock. It runs in the background: a calendar
 * request never waits for it, and until an index exists the queries are only slower, never
 * wrong. A failed build is retried on a later request.
 */
import pool from '../db';
import { ensureIndex } from '../dbSchemaGuard';
import { CALENDAR_INDEXES } from './calendarIndexRule';

const RETRY_AFTER_MS = 10 * 60 * 1000;

let started: Promise<void> | null = null;
let failedAt = 0;

async function build(): Promise<void> {
  for (const [name, table, columns] of CALENDAR_INDEXES) {
    const present = await pool.query(`SELECT to_regclass($1) AS t`, [`public.${table}`]);
    if (!present.rows[0]?.t) continue; // table is created on first use elsewhere: nothing to index yet
    await ensureIndex(pool, name, `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${name} ON public.${table} (${columns})`);
  }
}

/** Start building the calendar indexes if that has not been done; returns at once. */
export function ensureCalendarIndexesSoon(): void {
  if (started) return;
  if (failedAt && Date.now() - failedAt < RETRY_AFTER_MS) return;
  started = build().catch((err) => {
    console.warn('[calendar-indexes] not built yet, will retry:', err instanceof Error ? err.message : err);
    failedAt = Date.now();
    started = null;
  });
}
