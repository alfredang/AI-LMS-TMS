import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { calendar_v3 } from 'googleapis';
import { ensureBasicClassCalendar, type BasicBinding, type BasicCalendarDependencies } from '../lib/calendar/basicClassCalendar';

test('a committed class restore reactivates the original Google event without touching its details', async () => {
  const requireFixture = createRequire(__filename);
  const originals = new Map<string, NodeModule | undefined>();
  const stub = (name: string, exports: unknown) => {
    const id = requireFixture.resolve(name);
    originals.set(id, requireFixture.cache[id]);
    requireFixture.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
  };
  const original: calendar_v3.Schema$Event = {
    id: 'series', status: 'tentative', etag: 'version',
    description: 'Course Run ID: 12345\nTrainer notes',
    attendees: [{ email: 'learner@example.test', responseStatus: 'accepted' }],
    hangoutLink: 'https://meet.google.com/example',
    start: { dateTime: '2026-12-28T09:00:00+08:00' },
    end: { dateTime: '2026-12-28T17:00:00+08:00' },
  };
  let event = { ...original };
  let status = 'Cancelled';
  let funded = true;
  let savedStatus: string | undefined;
  let writes = 0;
  let staleVersion = false;
  const query = async (sql: string, args: unknown[] = []) => {
    if (sql.includes('WITH previous AS')) {
      assert.match(sql, /FOR UPDATE/);
      const previous_class_status = status;
      // The confirmation rule stores Pending when there is no learner.
      status = args[0] === 'Confirmed' ? 'Pending' : String(args[0]);
      return { rows: [{ id: 'run', previous_class_status, class_status: status }] };
    }
    if (sql.includes('AS course_code')) return { rows: [{ id: 'run', course_run_id: '12345', course_code: 'TGS-1', title: 'Course' }] };
    if (sql.includes('AS funded')) return { rows: [{ active: status !== 'Cancelled', cancelled: status === 'Cancelled', funded }] };
    if (sql.includes('SELECT google_event_id,base_event_id')) return { rows: [{ google_event_id: 'day-1', base_event_id: 'series' }] };
    if (sql.includes('SELECT DISTINCT base_event_id') || sql.includes('SELECT DISTINCT start_date')) return { rows: [] };
    if (sql.includes('INSERT INTO course_run_calendar_cancellation')) savedStatus = String(args[3]);
    if (sql.includes('SELECT event_id, previous_status')) {
      return { rows: savedStatus ? [{ event_id: 'series', previous_status: savedStatus }] : [] };
    }
    if (sql.includes('DELETE FROM course_run_calendar_cancellation')) savedStatus = undefined;
    if (sql.includes('DELETE FROM course_run_calendar_event')) assert.fail('Keep the native bindings for a whole-class cancellation');
    return { rows: [] };
  };
  const events = {
    get: async ({ eventId }: { eventId: string }) => {
      assert.equal(eventId, 'series');
      return { data: event };
    },
    applyPatch: async (args: calendar_v3.Params$Resource$Events$Patch, options?: { headers: Record<string, string> }) => {
      assert.equal(args.eventId, 'series');
      assert.equal(args.sendUpdates, 'none');
      const expected = status === 'Cancelled' ? 'cancelled' : 'tentative';
      assert.deepEqual(args.requestBody, { status: expected });
      if (expected !== 'cancelled') assert.equal(options?.headers['If-Match'], 'version');
      writes++;
      if (!staleVersion) event = { ...event, status: expected };
      return { data: event };
    },
  };
  stub('../lib/db', { __esModule: true, default: { query, connect: async () => ({ query, release() {} }) } });
  stub('../lib/calendar/calendarClient', { getCalendarClient: async () => ({ calendarId: 'test', calendar: { events } }) });
  stub('../lib/calendar/googleCalendarWriter', { flushCalendarStatus: (id: string) => requireFixture('../lib/calendar/ensureClassCalendarEvent').restoreClassCalendarEvents(id) });
  try {
    const { removeClassCalendarEvents, restoreClassCalendarEvents } = requireFixture('../lib/calendar/ensureClassCalendarEvent');
    const { updateAdminClassRun } = requireFixture('../lib/class/updateAdminClassRun');
    const update = (value: string) => updateAdminClassRun('run', ['class_status = $1'], [value], { statusChanged: true });

    assert.equal((await removeClassCalendarEvents('run', { requireCancelled: true })).removed, 1);
    assert.equal(savedStatus, 'tentative');
    const restored = await update('Confirmed');
    assert.equal(restored.data.class_status, 'Pending');
    assert.equal(restored.calendar.status, 'restored');
    assert.deepEqual(event, original);
    assert.equal(savedStatus, undefined);
    assert.equal((await update('Confirmed')).calendar, undefined);
    assert.equal(writes, 2);

    assert.equal((await removeClassCalendarEvents('run', { requireCancelled: true })).status, 'skipped');
    assert.equal(writes, 2);
    funded = false;
    assert.equal((await restoreClassCalendarEvents('run')).status, 'skipped');
    funded = true;

    status = 'Cancelled';
    await removeClassCalendarEvents('run', { requireCancelled: true });
    staleVersion = true;
    const report = await update('Confirmed');
    assert.equal(report.data.class_status, 'Pending');
    assert.equal(report.calendar.status, 'review');
    assert.equal(savedStatus, 'tentative');
  } finally {
    for (const [id, previous] of originals) {
      if (previous) requireFixture.cache[id] = previous;
      else delete requireFixture.cache[id];
    }
  }
});

test('an expired Google event is replaced once and the native binding follows it', async () => {
  let binding: BasicBinding = { eventId: 'expired', owned: true, scheduleHash: '' };
  const inventory: calendar_v3.Schema$Event[] = [];
  const events = {
    list: async () => ({ data: { items: inventory } }),
    get: async ({ eventId }: { eventId: string }) => {
      const event = inventory.find(row => row.id === eventId);
      if (!event) throw Object.assign(new Error('expired'), { code: 410 });
      return { data: event };
    },
    createEvent: async (args: calendar_v3.Params$Resource$Events$Insert) => {
      assert.equal(args.sendUpdates, 'none');
      const event: calendar_v3.Schema$Event = { ...args.requestBody, status: 'confirmed' };
      inventory.push(event);
      return { data: event };
    },
    applyPatch: async () => assert.fail('A freshly created event should already match'),
  } as unknown as BasicCalendarDependencies['events'];
  const deps: BasicCalendarDependencies = {
    calendarId: 'test', events,
    binding: async () => binding,
    save: async (_session, next) => {
      if (binding.eventId === 'expired') assert.equal(next.replacesEventId, 'expired');
      binding = next;
    },
  };
  const input = {
    key: 'fixture', lmsRunId: 'run', courseRunId: '12345', courseCode: 'TGS-1', title: 'Course',
    sessions: [{ key: 'day-one', date: '2026-12-28', startTime: '09:00', endTime: '17:00', mode: 'Physical' as const, venue: 'Room' }],
  };
  const created = await ensureBasicClassCalendar(input, deps, { restoring: true });
  assert.equal(created.created, 1);
  assert.equal(created.errors, 0);
  assert.notEqual(binding.eventId, 'expired');
  const retried = await ensureBasicClassCalendar(input, deps, { restoring: true });
  assert.deepEqual(retried.eventIds, created.eventIds);
  assert.equal(inventory.length, 1);
});
