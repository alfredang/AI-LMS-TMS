import test from 'node:test';
import assert from 'node:assert/strict';
import { createTtlCache } from '../lib/cache/ttlCache';
import { isUuid, myEventsSql } from '../lib/calendar/myEventsQuery';
import { calendarClassRanSql, calendarLearnerCountSql } from '../lib/calendar/myCalendarRule';
import {
  type MyClassEvent, STALE_AFTER_MS, MAX_AGE_MS, clearMyEventsCache, loadMonths, monthBounds,
  monthsBetween, prefetchAround, readRange, shiftMonth,
} from '../lib/calendar/myEventsCache';
import { adminRangeCount, adminRangeKey, clearAdminRangeCache, getAdminRange, setAdminRange } from '../lib/calendar/adminRangeCache';
import { CALENDAR_INDEXES } from '../lib/calendar/calendarIndexRule';
import fs from 'node:fs';
import path from 'node:path';

// User request 2026-12-17: "it takes a long while for the events to show, add an effective
// cache system to render the backend and calendar faster". The events API took 6 to 10 s on
// live for every user. Three layers hold the fix: the staged query, the server cache and the
// browser's per-month cache.

const USER = '11111111-2222-3333-4444-555555555555';
const OTHER = '99999999-2222-3333-4444-555555555555';

// ── Server cache (lib/cache/ttlCache.ts) ──────────────────────────────────────

test('server cache: a value is served until its time limit, then loaded again', async () => {
  let clock = 1_000;
  let loads = 0;
  const cache = createTtlCache<number>({ ttlMs: 30_000, maxEntries: 10, now: () => clock });
  const load = async () => ++loads;

  assert.deepEqual(await cache.get('k', load), { value: 1, hit: false });
  clock += 29_999;
  assert.deepEqual(await cache.get('k', load), { value: 1, hit: true });
  clock += 1;
  assert.deepEqual(await cache.get('k', load), { value: 2, hit: false });
  assert.equal(loads, 2);
});

test('server cache: callers asking for the same key while it loads share one load', async () => {
  let loads = 0;
  let release: (v: string) => void = () => undefined;
  const cache = createTtlCache<string>({ ttlMs: 1000, maxEntries: 10 });
  const load = () => { loads++; return new Promise<string>((resolve) => { release = resolve; }); };

  const a = cache.get('k', load);
  const b = cache.get('k', load);
  const c = cache.get('other', async () => 'x');
  release('events');
  assert.deepEqual(await a, { value: 'events', hit: false });
  assert.deepEqual(await b, { value: 'events', hit: true });
  assert.deepEqual(await c, { value: 'x', hit: false });
  assert.equal(loads, 1);
});

test('server cache: a failed load is not kept, and fresh skips the cache', async () => {
  let loads = 0;
  const cache = createTtlCache<number>({ ttlMs: 1000, maxEntries: 10 });
  await assert.rejects(cache.get('k', async () => { loads++; throw new Error('db down'); }), /db down/);
  assert.deepEqual(await cache.get('k', async () => ++loads), { value: 2, hit: false });
  assert.deepEqual(await cache.get('k', async () => ++loads), { value: 2, hit: true });
  assert.deepEqual(await cache.get('k', async () => ++loads, { fresh: true }), { value: 3, hit: false });
  assert.deepEqual(await cache.get('k', async () => ++loads), { value: 3, hit: true });
});

test('server cache: the size is bounded, oldest dropped first, and keys can be forgotten', async () => {
  const cache = createTtlCache<string>({ ttlMs: 1000, maxEntries: 2 });
  await cache.get(`${USER}|trainer|a`, async () => 'a');
  await cache.get(`${USER}|trainer|b`, async () => 'b');
  await cache.get(`${OTHER}|trainer|a`, async () => 'c');
  assert.equal(cache.size(), 2);
  assert.equal((await cache.get(`${USER}|trainer|a`, async () => 'reloaded')).hit, false); // dropped as oldest

  assert.equal(cache.deleteWhere((key) => key.startsWith(`${USER}|`)), 1);
  assert.equal((await cache.get(`${OTHER}|trainer|a`, async () => 'x')).hit, true); // another user is untouched
  cache.clear();
  assert.equal(cache.size(), 0);
});

test('server cache: a load that started before the key was forgotten does not put its value back', async () => {
  let release: (v: string) => void = () => undefined;
  const cache = createTtlCache<string>({ ttlMs: 1000, maxEntries: 10 });
  const slow = cache.get('k', () => new Promise<string>((resolve) => { release = resolve; }));
  cache.delete('k'); // the data changed while the old query was running
  release('old');
  assert.equal((await slow).value, 'old');
  assert.deepEqual(await cache.get('k', async () => 'new'), { value: 'new', hit: false });
});

// ── The staged query (lib/calendar/myEventsQuery.ts) ──────────────────────────

test('events query: the costly class rule runs after the cheap narrowing, never before', () => {
  for (const role of ['trainer', 'learner'] as const) {
    const sql = myEventsSql(role);
    const at = (needle: string) => { const i = sql.indexOf(needle); assert.ok(i >= 0, `${role}: ${needle}`); return i; };
    const ids = at('my_run_ids AS MATERIALIZED');
    const candidates = at('candidates AS MATERIALIZED');
    const checked = at('checked AS MATERIALIZED');
    const runs = at('my_runs AS MATERIALIZED');
    assert.ok(ids < candidates && candidates < checked && checked < runs);

    // The rule appears once, inside the `checked` stage, in its SELECT list.
    const rule = calendarClassRanSql('cr');
    assert.equal(sql.split(rule).length - 1, 1);
    const ruleAt = sql.indexOf(rule);
    assert.ok(ruleAt > checked && ruleAt < runs);
    assert.ok(sql.slice(checked, runs).includes(`SELECT cr.id, ${rule} AS ran`));

    // The learner count is worked out only for the classes that passed.
    const countAt = sql.indexOf(calendarLearnerCountSql('cr'));
    assert.ok(countAt > runs);

    // The cheap stage holds the status, the deleted flag and the window, and no rule.
    const cheap = sql.slice(candidates, checked);
    assert.ok(cheap.includes(`COALESCE(cr.class_status::text, '') = 'Confirmed'`));
    assert.ok(cheap.includes('COALESCE(cr.is_deleted, false) = false'));
    assert.ok(cheap.includes('win.start_date >= $1 AND win.start_date <= $2'));
    assert.ok(!cheap.includes('course_attendance') && !cheap.includes('ssg_enrolment'));
  }
});

test('events query: the user id is compared as a uuid, so indexes apply', () => {
  for (const role of ['trainer', 'learner'] as const) {
    const sql = myEventsSql(role);
    assert.ok(!/::text\s*=\s*\$3/.test(sql), 'no column cast to text against the user id');
    assert.ok(sql.includes('$3::uuid'));
  }
  assert.ok(myEventsSql('learner').includes('e.user_id = $3::uuid'));
  assert.ok(myEventsSql('trainer').includes('crt.trainer_id = $3::uuid'));
  assert.ok(isUuid(USER));
  assert.ok(isUuid(USER.toUpperCase()));
  assert.ok(!isUuid('service'));
  assert.ok(!isUuid(`${USER}' OR 1=1`));
  assert.ok(!isUuid(''));
});

test('events API: the route checks the user id and never builds its own SQL', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'pages', 'api', 'calendar', 'my-events.ts'), 'utf8');
  assert.ok(src.includes('isUuid(userId)'));
  assert.ok(src.includes('loadMyEvents('));
  assert.ok(!src.includes('pool.query'));
});

test('calendar indexes: the app and the migration create the same indexes', () => {
  const migration = fs.readFileSync(path.join(__dirname, '..', 'database', 'migrations', 'calendar_query_indexes.sql'), 'utf8');
  assert.ok(CALENDAR_INDEXES.length >= 2);
  for (const [name, table, columns] of CALENDAR_INDEXES) {
    assert.match(name, /^[a-z_][a-z0-9_]*$/);
    assert.ok(new RegExp(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${name}\\s+ON public\\.${table} \\(${columns}\\)`).test(migration), name);
  }
});

// ── Browser cache, per month (lib/calendar/myEventsCache.ts) ──────────────────

const ev = (date: string, runId = '1513627'): MyClassEvent => ({
  courseRunUuid: `uuid-${runId}`, courseRunId: runId, courseCode: 'TGS-2024043854', courseTitle: 'Develop', classStatus: 'Confirmed',
  date, startTime: '09:30', endTime: '18:30', dayNumber: 1, totalDays: 2, sessionCount: 2, classType: 'Physical',
  modesOfTraining: ['Classroom'], venue: 'Tower 1', virtualMeetingLink: null, trainerNames: 'A Trainer', learnerCount: 2,
});

/** A fake API: returns the events inside the window and records each call. */
const fakeApi = (all: MyClassEvent[]) => {
  const calls: string[] = [];
  const load = async (start: string, end: string) => {
    calls.push(`${start}..${end}`);
    return all.filter((e) => e.date >= start && e.date <= end);
  };
  return { calls, load };
};

test('browser cache: month arithmetic', () => {
  assert.deepEqual(monthsBetween('2026-11-30', '2027-01-10'), ['2026-11', '2026-12', '2027-01']);
  assert.deepEqual(monthsBetween('2026-12-14', '2026-12-20'), ['2026-12']);
  assert.deepEqual(monthsBetween('2026-12-17', '2026-12-17'), ['2026-12']);
  assert.deepEqual(monthsBetween('2027-01-10', '2026-11-30'), []);
  assert.deepEqual(monthBounds('2026-12'), { start: '2026-12-01', end: '2026-12-31' });
  assert.deepEqual(monthBounds('2027-02'), { start: '2027-02-01', end: '2027-02-28' });
  assert.deepEqual(monthBounds('2028-02'), { start: '2028-02-01', end: '2028-02-29' });
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2027-01', -1), '2026-12');
  assert.equal(shiftMonth('2026-06', -1), '2026-05');
});

test('browser cache: the month grid is one request of whole months, and every view then reads it', async () => {
  clearMyEventsCache();
  const api = fakeApi([ev('2026-11-30', '1'), ev('2026-12-01'), ev('2026-12-02'), ev('2026-12-19', '1324010'), ev('2027-01-05', '9')]);

  const empty = readRange(USER, 'trainer', '2026-11-30', '2027-01-10');
  assert.equal(empty.complete, false);
  assert.deepEqual(empty.missing, ['2026-11', '2026-12', '2027-01']);

  await loadMonths(USER, 'trainer', empty.missing, api.load);
  assert.deepEqual(api.calls, ['2026-11-01..2027-01-31']);

  const grid = readRange(USER, 'trainer', '2026-11-30', '2027-01-10');
  assert.equal(grid.complete, true);
  assert.deepEqual(grid.stale, []);
  assert.deepEqual(grid.events.map((e) => e.date), ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-19', '2027-01-05']);

  // Week, day and a later month grid are answered from the same months: no new request.
  assert.deepEqual(readRange(USER, 'trainer', '2026-11-30', '2026-12-06').events.map((e) => e.date), ['2026-11-30', '2026-12-01', '2026-12-02']);
  assert.deepEqual(readRange(USER, 'trainer', '2026-12-19', '2026-12-19').events.map((e) => e.courseRunId), ['1324010']);
  assert.equal(readRange(USER, 'trainer', '2026-12-14', '2026-12-20').complete, true);
  assert.equal(api.calls.length, 1);

  // Another role, and another user, share nothing.
  assert.equal(readRange(USER, 'learner', '2026-12-01', '2026-12-31').complete, false);
  assert.equal(readRange(OTHER, 'trainer', '2026-12-01', '2026-12-31').complete, false);
});

test('browser cache: a month with no class is cached as empty, and only missing months are fetched', async () => {
  clearMyEventsCache();
  const api = fakeApi([ev('2026-12-01')]);
  await loadMonths(USER, 'trainer', ['2026-12'], api.load);

  const next = readRange(USER, 'trainer', '2026-12-28', '2027-02-07');
  assert.deepEqual(next.missing, ['2027-01', '2027-02']);
  await loadMonths(USER, 'trainer', next.missing, api.load);
  assert.deepEqual(api.calls, ['2026-12-01..2026-12-31', '2027-01-01..2027-02-28']);

  const again = readRange(USER, 'trainer', '2026-12-28', '2027-02-07');
  assert.equal(again.complete, true); // January and February hold no class, and are still cached
  assert.deepEqual(again.events, []);
});

test('browser cache: the months either side are fetched ahead, once', async () => {
  clearMyEventsCache();
  const api = fakeApi([ev('2026-10-20', '5'), ev('2026-12-01'), ev('2027-02-03', '6')]);
  await loadMonths(USER, 'trainer', ['2026-11', '2026-12', '2027-01'], api.load);

  assert.deepEqual(prefetchAround(USER, 'trainer', '2026-11-30', '2027-01-10', api.load), ['2026-10', '2027-02']);
  assert.deepEqual(prefetchAround(USER, 'trainer', '2026-11-30', '2027-01-10', api.load), []); // already on their way
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(api.calls.slice(1).sort(), ['2026-10-01..2026-10-31', '2027-02-01..2027-02-28']);

  // Next (the January grid) and Prev (the November grid) now need no request.
  assert.equal(readRange(USER, 'trainer', '2026-12-28', '2027-02-07').complete, true);
  assert.equal(readRange(USER, 'trainer', '2026-10-26', '2026-12-06').complete, true);
  assert.deepEqual(prefetchAround(USER, 'trainer', '2026-11-30', '2027-01-10', api.load), []);
});

test('browser cache: two callers wanting the same month share one request', async () => {
  clearMyEventsCache();
  const api = fakeApi([ev('2026-12-01')]);
  await Promise.all([
    loadMonths(USER, 'trainer', ['2026-12'], api.load),
    loadMonths(USER, 'trainer', ['2026-12'], api.load),
  ]);
  assert.equal(api.calls.length, 1);
});

test('browser cache: an old month is shown and marked stale; a failed request keeps what was cached', async (t) => {
  clearMyEventsCache();
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-17T12:00:00Z') });
  const api = fakeApi([ev('2026-12-01')]);
  await loadMonths(USER, 'trainer', ['2026-12'], api.load);

  t.mock.timers.tick(STALE_AFTER_MS + 1);
  const later = readRange(USER, 'trainer', '2026-12-01', '2026-12-31');
  assert.equal(later.complete, true);
  assert.deepEqual(later.stale, ['2026-12']);
  assert.equal(later.events.length, 1);

  await assert.rejects(loadMonths(USER, 'trainer', ['2026-12'], async () => { throw new Error('offline'); }), /offline/);
  assert.equal(readRange(USER, 'trainer', '2026-12-01', '2026-12-31').events.length, 1);

  t.mock.timers.tick(MAX_AGE_MS);
  assert.equal(readRange(USER, 'trainer', '2026-12-01', '2026-12-31').complete, false); // too old to show
});

test('browser cache: logout drops everything, and a request still running stores nothing after it', async () => {
  clearMyEventsCache();
  let release: (v: MyClassEvent[]) => void = () => undefined;
  const slow = loadMonths(USER, 'trainer', ['2026-12'], () => new Promise<MyClassEvent[]>((resolve) => { release = resolve; }));
  clearMyEventsCache(); // logout while the request is on its way
  release([ev('2026-12-01')]);
  await slow;
  assert.equal(readRange(USER, 'trainer', '2026-12-01', '2026-12-31').complete, false);
});

// ── Admin Calendar: last copy of a range (lib/calendar/adminRangeCache.ts) ────

test('admin calendar: a range keeps its last copy, a few ranges at most, cleared on logout', () => {
  clearAdminRangeCache();
  const key = adminRangeKey('2026-11-30', '2027-01-11');
  assert.equal(getAdminRange(key), null);
  setAdminRange(key, [{ id: 1 }]);
  assert.deepEqual(getAdminRange(key), [{ id: 1 }]);
  setAdminRange(key, [{ id: 2 }]); // the server's newer answer replaces it
  assert.deepEqual(getAdminRange(key), [{ id: 2 }]);

  for (let i = 0; i < 20; i++) setAdminRange(adminRangeKey(`m${i}`, `m${i}`), []);
  assert.equal(adminRangeCount(), 8);
  assert.equal(getAdminRange(key), null); // oldest dropped first
  clearAdminRangeCache();
  assert.equal(adminRangeCount(), 0);
});

test('admin calendar: the view always asks the server, and the route no longer alters the table per request', () => {
  const view = fs.readFileSync(path.join(__dirname, '..', 'components', 'admin', 'InAppCalendar.tsx'), 'utf8');
  const fetchRange = view.slice(view.indexOf('const fetchRange = useCallback'), view.indexOf('// Google-Calendar match for the same range'));
  assert.ok(fetchRange.includes(`fetch(getApiUrl(\`/api/admin/classes-by-date?`));
  assert.ok(fetchRange.includes('getAdminRange'));
  assert.ok(!/if \(lastCopy\)[^\n]*return/.test(fetchRange), 'a cached copy never replaces the request');

  const route = fs.readFileSync(path.join(__dirname, '..', 'pages', 'api', 'admin', 'classes-by-date.ts'), 'utf8');
  assert.ok(!/pool\.query\(\s*'ALTER TABLE/.test(route));
  assert.ok(route.includes('ensureCalendarIndexesSoon()'));
});
