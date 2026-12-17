/**
 * The Learner and Trainer Calendars' events, loaded and cached (/api/calendar/my-events).
 *
 * Query: lib/calendar/myEventsQuery.ts (staged, so the costly calendar rule runs only for
 * the caller's own classes in the window). Indexes: lib/calendar/calendarIndexes.ts.
 *
 * SERVER CACHE (2026-12-17). A result is kept for MY_EVENTS_TTL_MS per (user, role, window)
 * in lib/cache/ttlCache.ts, and callers asking for the same window while it loads share one
 * query. The browser keeps its own copy per month (lib/calendar/myEventsCache.ts) and asks
 * again in the background, so this layer mainly absorbs repeats: a second tab, the months
 * the browser fetches ahead, a reload. The time limit is the longest a change (a new class,
 * a changed Meet link) can stay unseen here, which is why it is 30 seconds and not minutes;
 * `fresh: true` skips the cache.
 *
 * Per user, never shared: the user id is part of the key.
 */
import pool from '../db';
import { createTtlCache } from '../cache/ttlCache';
import { queryWithoutJit } from '../dbSchemaGuard';
import { formatClassVenue, getTenantDefaultClassVenue } from '../class/classVenue';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { getModeLabel } from '../ssg/sessionEditHelpers';
import { ensureCalendarIndexesSoon } from './calendarIndexes';
import type { MyClassEvent } from './myEventsCache';
import { type MyCalendarRole, myEventsSql } from './myEventsQuery';

/** How long a loaded window is served before it is queried again. */
export const MY_EVENTS_TTL_MS = 30 * 1000;

const cache = createTtlCache<MyClassEvent[]>({ ttlMs: MY_EVENTS_TTL_MS, maxEntries: 500 });

// course_session.start_date is compact YYYYMMDD text
const isoToCompact = (iso: string): string => iso.replace(/-/g, '');
const compactToIso = (compact: string): string =>
  compact && compact.length === 8 ? `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}` : compact || '';

export interface MyEventsRequest {
  /** app_user.id (a uuid: check with isUuid before calling). */
  userId: string;
  role: MyCalendarRole;
  /** Window, YYYY-MM-DD, both inclusive. */
  start: string;
  end: string;
}

async function queryMyEvents({ userId, role, start, end }: MyEventsRequest): Promise<MyClassEvent[]> {
  await ensureClassMembershipTables(); // classMemberSql: the learner's classes and the learner count
  ensureCalendarIndexesSoon();
  // JIT off: the query is many small sub-selects, where compiling costs more than running.
  const result = await queryWithoutJit(pool, myEventsSql(role), [isoToCompact(start), isoToCompact(end), userId]);

  const tenantVenue = result.rows.length > 0 ? await getTenantDefaultClassVenue() : '';
  return result.rows.map((row: any): MyClassEvent => ({
    courseRunUuid: row.course_run_uuid,
    courseRunId: row.course_run_id,
    courseCode: row.course_code,
    courseTitle: row.course_title,
    classStatus: row.class_status,
    date: compactToIso(row.session_date),
    startTime: row.start_time || '',
    endTime: row.end_time || '',
    dayNumber: Number(row.day_number),
    totalDays: Number(row.total_days),
    sessionCount: Number(row.session_count),
    classType: row.class_type,
    modesOfTraining: (row.modes || []).map((m: string) => getModeLabel(m).replace(/^\d+\s*-\s*/, '')),
    // A Virtual class has no venue; Physical and Hybrid show the run's venue
    // (the tenant's default class venue when the run is at its own premises).
    venue: /virtual/i.test(row.class_type) ? 'Online' : (formatClassVenue(row, tenantVenue) || null),
    virtualMeetingLink: row.virtual_meeting_link || null,
    trainerNames: row.trainer_names || '',
    learnerCount: Number(row.learner_count) || 0,
  }));
}

const keyOf = (r: MyEventsRequest): string => `${r.userId}|${r.role}|${r.start}|${r.end}`;

/** The user's own class days in the window; `cached` says the server cache answered. */
export async function loadMyEvents(
  request: MyEventsRequest,
  options: { fresh?: boolean } = {}
): Promise<{ events: MyClassEvent[]; cached: boolean }> {
  const { value, hit } = await cache.get(keyOf(request), () => queryMyEvents(request), { fresh: options.fresh });
  return { events: value, cached: hit };
}

/** Drop the cached windows of one user (or of everyone): call after changing their classes. */
export function forgetMyEvents(userId?: string): void {
  if (!userId) { cache.clear(); return; }
  cache.deleteWhere((key) => key.startsWith(`${userId}|`));
}
