/**
 * myEventsCache: the browser's copy of the Learner and Trainer Calendars' events
 * (/api/calendar/my-events).
 *
 * MyCalendarView is rendered from a switch in TrainerLayout/LearnerLayout, so it UNMOUNTS
 * whenever the user visits another page and remounts with empty state. This module keeps
 * the fetched events in a module-level Map that survives unmounts, so what was already seen
 * paints instantly and is only checked again in the background.
 *
 * KEPT PER CALENDAR MONTH (2026-12-17), not per requested range. The calendar asks for a
 * different range in every view (the month grid is six weeks, the week view seven days, the
 * day view one), so a cache keyed by the exact range missed on every switch of view and on
 * every Prev / Next. Events are now stored by the month of their date, whatever range
 * brought them in:
 *   - a range is answered from the months it touches (Day, Week, Month and List share them);
 *   - months that are missing or stale are fetched in ONE request, whole months at a time;
 *   - the month before and the month after are fetched ahead (prefetchAround), so Prev and
 *     Next paint from the cache.
 * A month can be stored on its own because nothing in an event depends on the window asked
 * for: "Day k/n" counts every session day of the class (lib/calendar/myEventsQuery.ts).
 *
 * Cached per (user, role, month), never shared between accounts. sessionStorage is the
 * second tier, so a page reload still paints instantly; it is per tab and cleared on logout
 * by clearMyEventsCache().
 *
 * No app imports: the fetch is passed in (RangeLoader), so the module is unit-testable.
 */

export interface MyClassEvent {
  courseRunUuid: string;
  courseRunId: string;
  courseCode: string;
  courseTitle: string;
  classStatus: string;
  date: string; // YYYY-MM-DD
  startTime: string;
  endTime: string;
  dayNumber: number;
  totalDays: number;
  sessionCount: number;
  classType: string; // Physical | Virtual | Hybrid
  modesOfTraining: string[]; // SSG mode of training of the day's sessions
  venue: string | null; // 'Online' for a Virtual class
  virtualMeetingLink: string | null; // the class's Google Meet link
  trainerNames?: string; // assigned trainers (TMS, else TPGateway), comma separated
  learnerCount?: number; // calendarLearnerCountSql
}

/** Fetches the events of a window (YYYY-MM-DD, both inclusive). */
export type RangeLoader = (start: string, end: string) => Promise<MyClassEvent[]>;

interface MonthEntry {
  events: MyClassEvent[];
  fetchedAt: number;
}

/** A month older than this is shown at once and fetched again in the background. */
export const STALE_AFTER_MS = 5 * 60 * 1000;
/** A month older than this is treated as absent (too old to show at all). */
export const MAX_AGE_MS = 12 * 60 * 60 * 1000;

// v2 (2026-12-10): the API stopped returning Cancelled / unconfirmed past days
// (myCalendarRule.ts); a new prefix drops ranges cached before that.
// v3 (2026-12-14): events carry venue, Meet link and mode; Confirmed classes only.
// v4 (2026-12-17): one entry per calendar month instead of per requested range.
const SESSION_PREFIX = 'lms.myCalendar.v4:';
/** Every prefix this module has used, so logout also removes entries an older build wrote. */
const SESSION_PREFIX_ANY = 'lms.myCalendar.';

const memory = new Map<string, MonthEntry>();
/** Months being fetched, so two callers wanting the same month share one request. */
const inflight = new Map<string, Promise<void>>();
/** Bumped by clearMyEventsCache: a fetch that started before a logout stores nothing after it. */
let generation = 0;

const pad = (n: number): string => String(n).padStart(2, '0');

/** The calendar months ('YYYY-MM') a window touches, in order. */
export function monthsBetween(start: string, end: string): string[] {
  const first = start.slice(0, 7);
  const last = end.slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(first) || !/^\d{4}-\d{2}$/.test(last) || first > last) return [];
  const months: string[] = [];
  let y = Number(first.slice(0, 4));
  let m = Number(first.slice(5, 7));
  for (let guard = 0; guard < 600; guard++) {
    const month = `${y}-${pad(m)}`;
    months.push(month);
    if (month === last) break;
    m++;
    if (m > 12) { m = 1; y++; }
  }
  return months;
}

/** First and last day (YYYY-MM-DD) of a 'YYYY-MM' month. */
export function monthBounds(month: string): { start: string; end: string } {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate(); // day 0 of the next month
  return { start: `${month}-01`, end: `${month}-${pad(lastDay)}` };
}

/** The month `n` months after (or, when negative, before) a 'YYYY-MM' month. */
export function shiftMonth(month: string, n: number): string {
  const index = Number(month.slice(0, 4)) * 12 + (Number(month.slice(5, 7)) - 1) + n;
  return `${Math.floor(index / 12)}-${pad((index % 12) + 1)}`;
}

const monthKey = (userId: string, role: string, month: string): string => `${userId}|${role}|${month}`;
const sessionKey = (key: string): string => `${SESSION_PREFIX}${key}`;

function readSession(key: string): MonthEntry | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(sessionKey(key));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.events) || typeof parsed.fetchedAt !== 'number') return null;
    return parsed as MonthEntry;
  } catch {
    return null;
  }
}

function writeSession(key: string, entry: MonthEntry): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(sessionKey(key), JSON.stringify(entry));
  } catch {
    // Quota or disabled storage: the in-memory tier still works.
  }
}

function dropSession(key: string): void {
  if (typeof window === 'undefined') return;
  try { window.sessionStorage.removeItem(sessionKey(key)); } catch { /* ignore */ }
}

/** One cached month, or null when absent or too old to show. */
function getMonth(key: string): MonthEntry | null {
  let entry = memory.get(key) || null;
  if (!entry) {
    entry = readSession(key);
    if (entry) memory.set(key, entry);
  }
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt > MAX_AGE_MS) {
    memory.delete(key);
    dropSession(key);
    return null;
  }
  return entry;
}

function setMonth(key: string, events: MyClassEvent[]): void {
  const entry: MonthEntry = { events, fetchedAt: Date.now() };
  memory.set(key, entry);
  writeSession(key, entry);
}

export interface RangeSnapshot {
  /** The cached events inside the window, in date order. */
  events: MyClassEvent[];
  /** Every month the window touches is cached: `events` is the whole answer. */
  complete: boolean;
  /** Months with no cached copy. */
  missing: string[];
  /** Months that are cached but older than STALE_AFTER_MS. */
  stale: string[];
}

/** What the cache holds for a window (YYYY-MM-DD, both inclusive). Never fetches. */
export function readRange(userId: string, role: string, start: string, end: string): RangeSnapshot {
  const events: MyClassEvent[] = [];
  const missing: string[] = [];
  const stale: string[] = [];
  const now = Date.now();
  for (const month of monthsBetween(start, end)) {
    const entry = getMonth(monthKey(userId, role, month));
    if (!entry) { missing.push(month); continue; }
    if (now - entry.fetchedAt > STALE_AFTER_MS) stale.push(month);
    for (const ev of entry.events) {
      if (ev.date >= start && ev.date <= end) events.push(ev);
    }
  }
  return { events, complete: missing.length === 0, missing, stale };
}

/**
 * Fetch the given months and store them, whole months in one request: the window runs from
 * the first day of the earliest month to the last day of the latest. Months another caller
 * is already fetching are waited for, not fetched twice. A failed request stores nothing
 * (the next call retries) and rejects.
 */
export function loadMonths(userId: string, role: string, months: string[], load: RangeLoader): Promise<void> {
  const wanted = Array.from(new Set(months)).sort();
  const waits: Promise<void>[] = [];
  const need: string[] = [];
  for (const month of wanted) {
    const running = inflight.get(monthKey(userId, role, month));
    if (running) waits.push(running); else need.push(month);
  }

  if (need.length > 0) {
    const first = monthBounds(need[0]);
    const last = monthBounds(need[need.length - 1]);
    const span = monthsBetween(first.start, last.end);
    const startedIn = generation;
    const request: Promise<void> = load(first.start, last.end)
      .then((events) => {
        if (startedIn !== generation) return; // logged out meanwhile: store nothing
        const byMonth = new Map<string, MyClassEvent[]>();
        for (const month of span) byMonth.set(month, []);
        for (const ev of events) byMonth.get(String(ev.date).slice(0, 7))?.push(ev);
        // A month with no class is stored too (as empty), or it would be fetched every time.
        byMonth.forEach((list, month) => setMonth(monthKey(userId, role, month), list));
      })
      .finally(() => {
        for (const month of span) {
          const key = monthKey(userId, role, month);
          if (inflight.get(key) === request) inflight.delete(key);
        }
      });
    for (const month of span) inflight.set(monthKey(userId, role, month), request);
    waits.push(request);
  }

  return Promise.all(waits).then(() => undefined);
}

/**
 * Fetch ahead the month before and the month after a window, when the cache does not hold
 * them, so Prev and Next paint at once. Best effort: a failure is ignored. Returns the
 * months it asked for.
 */
export function prefetchAround(userId: string, role: string, start: string, end: string, load: RangeLoader): string[] {
  const months = monthsBetween(start, end);
  if (months.length === 0) return [];
  const asked: string[] = [];
  for (const month of [shiftMonth(months[0], -1), shiftMonth(months[months.length - 1], 1)]) {
    const key = monthKey(userId, role, month);
    if (getMonth(key) || inflight.has(key)) continue;
    asked.push(month);
    loadMonths(userId, role, [month], load).catch(() => undefined);
  }
  return asked;
}

/** GET a my-events URL and return its events; throws when the API reports a failure. */
export async function fetchEvents(url: string): Promise<MyClassEvent[]> {
  const res = await fetch(url);
  const data = await res.json();
  if (!data?.success) throw new Error(data?.error || 'Failed to load calendar');
  return data.data?.events || [];
}

/** Drop everything: call on logout / user switch so no data crosses accounts. */
export function clearMyEventsCache(): void {
  generation++;
  memory.clear();
  inflight.clear();
  if (typeof window === 'undefined') return;
  try {
    const doomed: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const k = window.sessionStorage.key(i);
      if (k && k.startsWith(SESSION_PREFIX_ANY)) doomed.push(k);
    }
    doomed.forEach((k) => window.sessionStorage.removeItem(k));
  } catch {
    // ignore storage errors
  }
}
