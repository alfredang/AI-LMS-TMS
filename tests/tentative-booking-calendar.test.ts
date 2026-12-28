import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';

const load = createRequire(path.resolve('tests/tentative-booking-calendar.test.ts'));
const run = { id: 'run-uuid', course_run_id: '1234567', course_code: 'TGS-2023000001', title: 'Test Course',
  class_type: 'Physical', start_date: '2026-12-31', end_date: '2027-01-04',
  bookings: [{ id: 'a', email: 'Buyer@example.test' }, { id: 'b', email: 'buyer@example.test' },
    { id: 'c', email: 'second@example.test' }] };
const sessions = [
  { startDate: '20261231', startTime: '09:15', endTime: '13:15' },
  { startDate: '20261231', startTime: '14:00', endTime: '18:00' },
  { startDate: '20270104', startTime: '10:00', endTime: '16:00' },
];
const link = 'https://meet.google.com/abc-defg-hij';

test('staff booking uses saved contacts, syncs Meet, retains incomplete work and never creates learners', async () => {
  const originals = new Map<string, NodeModule | undefined>();
  const mock = (file: string, exports: object) => {
    const id = load.resolve(file);
    originals.set(id, load.cache[id]);
    load.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
  };
  const calls: string[] = [];
  let review = false, failMeet = false, disabled = false, active = true;
  mock('../lib/db', { __esModule: true, default: { query: async (sql: string, values: unknown[]) => {
    if (sql.includes('json_agg')) return { rows: active ? [run] : [] };
    if (sql.includes('virtual_meeting_link')) return { rows: [{ link }] };
    if (sql.includes('SET calendar_pending = false')) {
      assert.deepEqual(values, [['a','b','c']]); calls.push('complete'); return {};
    }
    throw Error('Unexpected query');
  } } });
  mock('../lib/ssg/syncRunSessions', { fetchSsgSessions: async () => ({ ok: true, sessions }) });
  mock('../lib/ssg/fillBookedRunSessions', { fillBookedRunSessions: async () => { calls.push('sessions'); return 3; } });
  mock('../lib/calendar/meetRecording', { ensureMeetAutoRecording: async () => { calls.push('recording'); return { status: 'on' }; } });
  mock('../lib/class/classVenue', { getTenantDefaultClassVenue: async () => 'Room', formatClassVenue: () => 'Room' });
  mock('../lib/calendar/ensureClassCalendarEvent', {
    ensureClassCalendarEvent: async (input: any) => {
      calls.push('calendar');
      assert.deepEqual(input.attendees, ['buyer@example.test','second@example.test']);
      if (disabled) return { status: 'skipped', reason: 'calendar sync disabled' };
      return { status: 'ok', warnings: review ? ['duplicate_events_for_human_review'] : [], eventIds: input.sessions.map((s: any) => s.key), meetLink: link };
    },
    storeClassMeetIfMissing: async (uuid: string, url: string) => {
      assert.deepEqual([uuid,url],[run.id,link]); calls.push('store');
    },
    syncExistingCalendarCourseInfo: async () => {
      calls.push('enrich');
      if (failMeet) throw Error('simulated Meet outage');
      return { status: 'ok', scanned: 2, details: review ? [{ autoRecordingStatus: 'on' }] : [] };
    },
  });
  try {
    const { tentativeEvent, syncTentativeBookingCalendar } = load('../lib/calendar/tentativeBookingCalendar');
    const scheduled = tentativeEvent(run, sessions, 'Room');
    assert.deepEqual(scheduled.sessions.map((s: any) => [s.date,s.startTime,s.endTime,s.venue]),
      [['2026-12-31','09:15','18:00','Room'],['2027-01-04','10:00','16:00','Room']]);
    const fallback = tentativeEvent(run, [], 'Room');
    assert.equal(fallback.courseRunId, undefined);
    assert.equal(fallback.key, scheduled.key);
    assert.equal(fallback.lmsRunId, run.id);
    assert.equal(fallback.sessions.length, 1);
    assert.equal(fallback.sessions[0].endDate, '2027-01-04');
    assert.equal(fallback.sessions[0].allDay, true);
    assert.match(await syncTentativeBookingCalendar(run.id, []), /all-day/);
    assert.deepEqual(calls.splice(0), ['calendar','store','recording']);
    assert.equal(await syncTentativeBookingCalendar(run.id), undefined);
    assert.deepEqual(calls.splice(0), ['sessions','calendar','store','enrich','complete','recording']);
    review = true;
    assert.match(await syncTentativeBookingCalendar(run.id), /existing event/);
    assert.deepEqual(calls.splice(0), ['sessions','calendar','store','enrich','complete']);
    review = false;
    failMeet = true;
    assert.match(await syncTentativeBookingCalendar(run.id, sessions), /Meet/);
    assert.ok(!calls.includes('complete'));
    disabled = true;
    assert.match(await syncTentativeBookingCalendar(run.id, sessions), /disabled/);
    active = false;
    calls.length = 0;
    await syncTentativeBookingCalendar(run.id, sessions);
    assert.deepEqual(calls, []);
  } finally {
    for (const [id, original] of originals) if (original) load.cache[id] = original; else delete load.cache[id];
  }
});
