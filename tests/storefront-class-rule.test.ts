import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  STOREFRONT_CLASS_SCHEMA_SQL, parseStorefrontClass, parseStorefrontEdit, planDayEvents, storefrontCalendarAction, storefrontGuests,
  type StorefrontClass,
} from '../lib/storefrontClass/storefrontClassRule';
import { eventChanges, mergeGuests, storefrontEventBody } from '../lib/storefrontClass/storefrontEventRule';
import { writeStorefrontClassCalendar, type StorefrontCalendarState } from '../lib/storefrontClass/storefrontClassGoogle';
import { storefrontDayRows } from '../lib/class/adminClassDisplay';

// User request, 2026-12-28: a non-WSQ class goes on the LMS Admin Calendar first, the LMS writes it to
// Google Calendar, and every edit and delete starts on the Admin Calendar.

const read = (file: string) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const raw = (over: object = {}) => ({
  site: 'sg', runId: 41, classId: 'C000123', courseCode: 'C209', courseTitle: 'Python Basics', days: ['2027-03-02', '2027-03-01'],
  startTime: '09:30:00', endTime: '17:30:00', mode: 1, venue: '12 Woodlands Square #07-85', venueText: '',
  trainer: { name: 'Tan Mei', email: 'Trainer@Example.com', guest: true }, confirmed: true, cancelled: false,
  learners: [{ name: 'A', email: 'a@example.com' }, { name: 'B', email: 'b@example.com' }, { name: 'No Mail', email: '' }],
  departed: [], meetLink: '', loginUrl: 'https://shop.example/lmslogin', adminUrl: '', eventIds: {}, version: 1000, ...over,
});
const cls = (over: object = {}): StorefrontClass => {
  const { value, errors } = parseStorefrontClass(raw(over));
  assert.deepEqual(errors, []);
  return value!;
};
const blank: StorefrontCalendarState = { eventIds: {}, guests: [], meetLink: '', meetSetup: '' };

test('only a readable non-WSQ class is taken', () => {
  assert.deepEqual(cls().days, ['2027-03-01', '2027-03-02']);
  assert.equal(cls().startTime, '09:30');
  for (const bad of [{ courseCode: 'TGS-2024043854' }, { days: ['2027-02-30'] }, { days: [] }, { classId: 'X1' }, { site: '' }, { version: 0 }]) {
    assert.equal(parseStorefrontClass(raw(bad)).value, null, JSON.stringify(bad));
  }
  assert.equal(parseStorefrontClass(undefined).value, null);
});

test('guests are the learners with an email and the trainer; an empty class has none', () => {
  assert.deepEqual(storefrontGuests(cls()), ['a@example.com', 'b@example.com', 'trainer@example.com']);
  assert.deepEqual(storefrontGuests(cls({ trainer: { name: 'Owner', email: 'owner@example.com', guest: false } })), ['a@example.com', 'b@example.com']);
  assert.deepEqual(storefrontGuests(cls({ learners: [] })), []);
});

test('when a class is on Google Calendar', () => {
  assert.equal(storefrontCalendarAction(cls(), '2027-02-01'), 'write');
  assert.equal(storefrontCalendarAction(cls({ confirmed: false }), '2027-02-01'), 'write'); // Pending too
  assert.equal(storefrontCalendarAction(cls({ learners: [] }), '2027-02-01'), 'remove');
  assert.equal(storefrontCalendarAction(cls({ learners: [] }), '2027-04-01'), 'leave'); // a past class is never cleared
  assert.equal(storefrontCalendarAction(cls({ confirmed: false }), '2027-04-01'), 'leave');
  assert.equal(storefrontCalendarAction(cls({ cancelled: true }), '2027-02-01'), 'leave');
});

test('a moved day keeps its event; only a day that is gone loses one', () => {
  assert.deepEqual(planDayEvents(['d1', 'd3'], { d1: 'a', d2: 'b' }), { byDay: { d1: 'a', d3: 'b' }, drop: [] });
  assert.deepEqual(planDayEvents(['d1'], { d1: 'a', d2: 'b' }), { byDay: { d1: 'a' }, drop: ['b'] });
  assert.deepEqual(planDayEvents(['d1', 'd2'], {}), { byDay: { d1: null, d2: null }, drop: [] });
});

test('an event that already matches is not written again, whatever its time stamp', () => {
  const c = cls();
  const want = storefrontEventBody(c, '2027-03-02', 'https://meet.google.com/abc-defg-hij', new Date('2027-01-01T00:00:00Z'));
  assert.equal(want.summary, 'Day 2 - Python Basics');
  const later = storefrontEventBody(c, '2027-03-02', 'https://meet.google.com/abc-defg-hij', new Date('2027-01-05T00:00:00Z'));
  const google = { ...want, start: { dateTime: '2027-03-02T01:30:00Z' }, end: { dateTime: '2027-03-02T17:30:00+08:00' }, guestsCanModify: undefined };
  assert.deepEqual(eventChanges(google, later), {});
  const noted = { ...google, description: google.description + '\nStaff note' };
  assert.deepEqual(eventChanges(noted, later), {});
  assert.match(eventChanges(noted, { ...later, description: later.description!.replace('Course Title:', 'Course Title: New') }).description!, /Staff note/);
  assert.deepEqual(Object.keys(eventChanges({ ...google, location: 'Elsewhere' }, later)), ['location']);
});

test('a guest the class does not know stays; one who left or was replaced goes', () => {
  const event = { attendees: [{ email: 'a@example.com', responseStatus: 'accepted' }, { email: 'visitor@example.com' }, { email: 'old@example.com' }],
    extendedProperties: { private: { mmsTrainer: 'old@example.com' } } };
  assert.deepEqual(mergeGuests(event, ['a@example.com', 'b@example.com'], [])!.map((g) => g.email), ['a@example.com', 'visitor@example.com', 'b@example.com']);
  assert.equal(mergeGuests({ attendees: [{ email: 'a@example.com' }] }, ['a@example.com'], ['gone@example.com']), null);
  assert.throws(() => mergeGuests({ attendeesOmitted: true }, [], []));
});

/** A small Google Calendar: every write must be silent, and a patch must name the version it read. */
function fakeGoogle() {
  const store = new Map<string, any>();
  const log: string[] = [];
  let n = 0;
  const gone = () => Object.assign(new Error('Not Found'), { code: 404 });
  const events = {
    get: async ({ eventId }: any) => { if (!store.has(eventId)) throw gone(); return { data: structuredClone(store.get(eventId)) }; },
    list: async ({ privateExtendedProperty }: any) => {
      log.push('list');
      const [k, v] = privateExtendedProperty[0].split('=');
      return { data: { items: [...store.values()].filter((e) => e.extendedProperties?.private?.[k] === v) } };
    },
    createEvent: async ({ requestBody, sendUpdates }: any) => {
      assert.equal(sendUpdates, 'none');
      const id = `ev${++n}`;
      store.set(id, { ...structuredClone(requestBody), id, etag: `"${id}-1"`, status: 'confirmed' });
      log.push(`insert ${id}`);
      return { data: structuredClone(store.get(id)) };
    },
    applyPatch: async ({ eventId, requestBody, sendUpdates, conferenceDataVersion }: any, opts: any) => {
      assert.equal(sendUpdates, 'none');
      const e = store.get(eventId);
      if (!e) throw gone();
      if (opts.headers['If-Match'] !== e.etag) throw Object.assign(new Error('Precondition Failed'), { code: 412 });
      if (requestBody.conferenceData) assert.equal(conferenceDataVersion, 1);
      const body = structuredClone(requestBody);
      if (body.conferenceData?.createRequest) {
        body.conferenceData = { conferenceId: 'abc-defg-hij', conferenceSolution: { key: { type: 'hangoutsMeet' } }, entryPoints: [{ entryPointType: 'video', uri: 'https://meet.google.com/abc-defg-hij' }] };
      }
      Object.assign(e, body, { etag: `"${eventId}-${log.length + 2}"` });
      log.push(`patch ${eventId} ${Object.keys(requestBody).join(',')}`);
      return { data: structuredClone(e) };
    },
    removeEvent: async ({ eventId, sendUpdates }: any) => {
      assert.equal(sendUpdates, 'none');
      if (!store.delete(eventId)) throw gone();
      log.push(`delete ${eventId}`);
      return { data: {} };
    },
  };
  return { store, log, client: { calendar: { events }, calendarId: 'cal@example.com' } as any };
}
function fakeRoom() {
  const calls: string[] = [];
  return { calls, tools: {
    record: async () => { calls.push('record'); return { status: 'turned_on', meetLink: '' } as any; },
    addCohost: async (_l: any, e: string) => { calls.push(`add ${e}`); return { status: 'added', meetLink: '' } as any; },
    removeCohost: async (_c: string, e: string) => { calls.push(`remove ${e}`); return { status: 'removed' } as any; },
  } };
}

test('a class from registration to deletion on Google Calendar', async () => {
  const g = fakeGoogle(), room = fakeRoom();
  // Pending: events with the learners, no Meet link.
  const pending = await writeStorefrontClassCalendar(cls({ confirmed: false, trainer: null }), blank, g.client, room.tools);
  assert.deepEqual([pending.ok, pending.meetLink, Object.keys(pending.eventIds)], [true, '', ['2027-03-01', '2027-03-02']]);
  assert.deepEqual(room.calls, []);
  // A trainer accepts: Meet link on every day, the trainer a guest and co-host.
  const confirmed = await writeStorefrontClassCalendar(cls(), pending, g.client, room.tools);
  assert.equal(confirmed.meetLink, 'https://meet.google.com/abc-defg-hij');
  assert.deepEqual(room.calls, ['add trainer@example.com']);
  for (const e of g.store.values()) {
    assert.equal(e.conferenceData.conferenceId, 'abc-defg-hij');
    assert.match(e.description, /Google Meet: https:\/\/meet\.google\.com\/abc-defg-hij/);
    assert.deepEqual(e.attendees.map((a: any) => a.email).sort(), ['a@example.com', 'b@example.com', 'trainer@example.com']);
  }
  // Sent again unchanged: nothing is written.
  const before = g.log.length;
  assert.deepEqual((await writeStorefrontClassCalendar(cls(), confirmed, g.client, room.tools)).eventIds, confirmed.eventIds);
  assert.equal(g.log.length, before);
  // One day moved, a learner removed, the trainer replaced: same two events, no new one.
  const moved = await writeStorefrontClassCalendar(cls({ days: ['2027-03-01', '2027-03-08'], learners: [{ name: 'A', email: 'a@example.com' }],
    trainer: { name: 'New', email: 'new@example.com', guest: true } }), confirmed, g.client, room.tools);
  assert.deepEqual(moved.eventIds, { '2027-03-01': 'ev1', '2027-03-08': 'ev2' });
  assert.deepEqual(room.calls.slice(1), ['remove trainer@example.com', 'add new@example.com']);
  assert.equal(g.store.get('ev2').start.dateTime, '2027-03-08T09:30:00');
  for (const e of g.store.values()) assert.deepEqual(e.attendees.map((a: any) => a.email), ['a@example.com', 'new@example.com']);
  // The last learner leaves: off Google Calendar.
  const empty = await writeStorefrontClassCalendar(cls({ learners: [] }), moved, g.client, room.tools);
  assert.deepEqual([empty.ok, empty.eventIds, g.store.size], [true, {}, 0]);
});

test('events the storefront wrote before are taken over, never made twice', async () => {
  const g = fakeGoogle();
  const one = await writeStorefrontClassCalendar(cls({ confirmed: false }), blank, g.client, fakeRoom().tools);
  // By the ids the storefront sends, and without them by the class number on the events.
  const byId = await writeStorefrontClassCalendar(cls({ confirmed: false, eventIds: one.eventIds }), blank, g.client, fakeRoom().tools);
  const byNumber = await writeStorefrontClassCalendar(cls({ confirmed: false }), blank, g.client, fakeRoom().tools);
  assert.deepEqual([byId.eventIds, byNumber.eventIds, g.store.size], [one.eventIds, one.eventIds, 2]);
});

test('an event deleted on Google is made again, and a failure keeps what was written', async () => {
  const g = fakeGoogle();
  const one = await writeStorefrontClassCalendar(cls({ confirmed: false }), blank, g.client, fakeRoom().tools);
  g.store.delete(one.eventIds['2027-03-02']);
  const again = await writeStorefrontClassCalendar(cls({ confirmed: false }), one, g.client, fakeRoom().tools);
  assert.deepEqual([again.ok, g.store.size, again.eventIds['2027-03-01']], [true, 2, one.eventIds['2027-03-01']]);
  const h = fakeGoogle();
  const insert = h.client.calendar.events.createEvent;
  let n = 0;
  h.client.calendar.events.createEvent = async (a: any) => { if (++n === 2) throw new Error('quota'); return insert(a); };
  const half = await writeStorefrontClassCalendar(cls({ confirmed: false }), blank, h.client, fakeRoom().tools);
  assert.deepEqual([half.ok, half.eventIds], [false, { '2027-03-01': 'ev1' }]);
  assert.match(half.notes.join(), /quota/);
  h.client.calendar.events.createEvent = insert;
  assert.equal((await writeStorefrontClassCalendar(cls({ confirmed: false }), half, h.client, fakeRoom().tools)).ok, true);
  assert.equal(h.store.size, 2);
});

test('an edit from the Admin Calendar is checked before it leaves', () => {
  assert.deepEqual(parseStorefrontEdit({ action: 'update', days: ['2027-03-09', '2027-03-08'] }).value, { action: 'update', days: ['2027-03-08', '2027-03-09'] });
  assert.deepEqual(parseStorefrontEdit({ action: 'remove_class' }).value, { action: 'remove_class', removeDate: true });
  for (const bad of [{}, { action: 'update' }, { action: 'update', days: ['2027-03-08', '2027-03-08'] }, { action: 'update', days: [''] },
    { action: 'update', startTime: '17:00', endTime: '09:00' }, { action: 'update', mode: 9 }, { action: 'remove_learner', learnerEmail: 'x' }]) {
    assert.equal(parseStorefrontEdit(bad).value, null, JSON.stringify(bad));
  }
});

test('the Admin Calendar gets one row per class day in range', () => {
  const { eventIds: _i, departed: _d, ...c } = cls();
  const rows = storefrontDayRows([{ ...c, calendar: { ok: true, note: '' } }], '2027-03-02', '2027-04-01');
  assert.deepEqual(rows.map((r) => [r.courseRunId, r.sessionDate, r.dayNumber, r.classStatus]), [['C000123', '2027-03-02', 2, 'Confirmed']]);
});

test('storefront classes stay out of the funded classes, and the migration is the twin of the schema', () => {
  assert.ok(read('database/migrations/storefront_class.sql').includes(STOREFRONT_CLASS_SCHEMA_SQL.trim()));
  for (const f of fs.readdirSync(path.join(__dirname, '../lib/storefrontClass'))) {
    assert.ok(!/\b(course_run|course_session|enrollment)\b/.test(read(`lib/storefrontClass/${f}`).replace(/\/\*[\s\S]*?\*\//g, '')), `${f} touches the funded classes`);
  }
  // A drag of a storefront class opens its dialog before the SSG rescheduler is reached.
  const grid = read('components/admin/InAppCalendar.tsx');
  const drop = grid.slice(grid.indexOf('const handleRunDayDrop'));
  assert.ok(drop.indexOf('if (p.storefront)') > 0 && drop.indexOf('if (p.storefront)') < drop.indexOf('rescheduleDay({'));
});
