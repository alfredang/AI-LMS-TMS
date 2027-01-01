/** User request, 2027-01-02: "fix the calendar and invitation gaps". The Google side of it. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { basicHash, ensureBasicClassCalendar, type BasicBinding, type BasicCalendarClass, type BasicCalendarDependencies } from '../lib/calendar/basicClassCalendar';
import { calendarCheckState, calendarFailureText, stuckCalendarItemsHtml, stuckCalendarKey, stuckUpdatesToSend } from '../lib/calendar/stuckCalendarRule';
import { ORDER_EMAIL_STAFF_KEYS } from '../lib/orderIntake/orderIntakeRule';
import { readFileSync } from 'node:fs';

const owner = basicHash(['fixture', 'class:fixture']);
const session = (date: string) => ({ key: date, date, startTime: '09:15', endTime: '18:00', mode: 'Physical' as const, venue: 'Room A' });
const input = (extra: Partial<BasicCalendarClass> = {}): BasicCalendarClass => ({
  key: 'class:fixture', lmsRunId: 'run-uuid', courseCode: 'TGS-2023000001', courseRunId: '1386857', title: 'AI Security Professional',
  usesSsgSchedule: true, canUpdateBasicFields: true, adminStatus: 'Confirmed', attendees: ['learner@example.test'], sessions: [session('2027-01-04')], ...extra,
});
const event = (id: string, date: string, extra: any = {}) => ({
  id, etag: 'v1', status: 'confirmed', summary: 'WSQ - AI Security Professional', location: 'Room A', colorId: '9',
  description: 'Course Title: AI Security Professional\nCourse Code: TGS-2023000001\nCourse Run ID: 1386857',
  start: { dateTime: `${date}T09:15:00+08:00` }, end: { dateTime: `${date}T18:00:00+08:00` }, attendees: [], ...extra,
});
const snapshot = (date: string, extra: any = {}) => ({ start: `${date}T09:15:00+08:00`, end: `${date}T18:00:00+08:00`,
  summary: 'WSQ - AI Security Professional', location: 'Room A', colorId: '9', ...extra });

function google(items: any[], extra: Partial<BasicCalendarDependencies> = {}) {
  const remote = new Map<string, any>(items.map(e => [e.id, e]));
  const bindings = new Map<string, BasicBinding>();
  const writes: { op: string; id: string; body: any }[] = [];
  const copy = (e: any) => ({ data: structuredClone(e) });
  const deps: BasicCalendarDependencies = {
    calendarId: 'fixture', binding: async s => bindings.get(s.key) || null, save: async (s, b) => { bindings.set(s.key, structuredClone(b)); },
    events: {
      list: async () => ({ data: { items: [...remote.values()].filter(e => !e.recurrence).map(e => structuredClone(e)) } }),
      instances: async ({ eventId }: any) => ({ data: { items: [...remote.values()].filter(e => e.recurringEventId === eventId).map(e => structuredClone(e)) } }),
      get: async ({ eventId }: any) => { if (!remote.has(eventId)) throw Object.assign(Error('missing'), { code: 404 }); return copy(remote.get(eventId)); },
      createEvent: async ({ requestBody, sendUpdates }: any) => {
        assert.equal(sendUpdates, 'none');
        writes.push({ op: 'create', id: requestBody.id, body: requestBody });
        remote.set(requestBody.id, { status: 'confirmed', etag: 'v1', ...structuredClone(requestBody) });
        return copy(remote.get(requestBody.id));
      },
      applyPatch: async ({ eventId, requestBody, sendUpdates }: any) => {
        assert.equal(sendUpdates, 'none');
        writes.push({ op: 'patch', id: eventId, body: requestBody });
        return copy(Object.assign(remote.get(eventId), structuredClone(requestBody), { etag: 'v' + writes.length }));
      },
    } as any, ...extra,
  };
  return { remote, bindings, writes, deps };
}
const guests = (e: any) => (e.attendees || []).map((a: any) => a.email);

test('an older series keeps the Meet room its days already have', async () => {
  const room = (code: string) => ({ hangoutLink: `https://meet.google.com/${code}`, conferenceData: { conferenceId: code,
    conferenceSolution: { key: { type: 'hangoutsMeet' } }, entryPoints: [{ entryPointType: 'video', uri: `https://meet.google.com/${code}` }] } });
  const days = ['2027-01-13', '2027-01-14'];
  const g = google([
    event('series', days[0], { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=WE,TH'] }),
    ...days.map((d, i) => event(`series_${i}`, d, { recurringEventId: 'series', originalStartTime: { dateTime: `${d}T09:15:00+08:00` }, ...room('abc-defg-hij') })),
  ]);
  const out = await ensureBasicClassCalendar(input({ sessions: days.map(session) }), g.deps);
  assert.equal(out.errors + out.reviews, 0);
  assert.ok(!g.writes.some(w => w.body.conferenceData), 'no second room, and no day moved to another one');
  for (const i of [0, 1]) {
    assert.match(g.remote.get(`series_${i}`).hangoutLink, /abc-defg-hij/);
    assert.deepEqual(guests(g.remote.get(`series_${i}`)), ['learner@example.test']);
  }
});

test('an event dragged to another day on Google goes back to the class day, other notes kept', async () => {
  const g = google([event('mine', '2026-12-29', { description: 'Course Code: TGS-2023000001\nCourse Run ID: 1386857\nBring a laptop' })]);
  g.bindings.set('2027-01-04', { eventId: 'mine', owned: true, scheduleHash: 'x', snapshot: snapshot('2027-01-04') });
  g.remote.get('mine').extendedProperties = { private: { lmsClassOwner: owner } };
  const out = await ensureBasicClassCalendar(input(), g.deps);
  assert.deepEqual([out.reviews, out.errors, out.created], [0, 0, 0]);
  assert.equal(g.remote.get('mine').start.dateTime, '2027-01-04T09:15:00+08:00');
  assert.match(g.remote.get('mine').description, /Bring a laptop/);
  assert.deepEqual(guests(g.remote.get('mine')), ['learner@example.test']);
  assert.equal((await ensureBasicClassCalendar(input(), g.deps)).updated, 0, 'nothing left to change');
});

test('an event someone gave to another course run is never pulled back', async () => {
  const g = google([event('mine', '2026-12-29', { description: 'Course Run ID: 999999' })]);
  g.bindings.set('2027-01-04', { eventId: 'mine', owned: true, scheduleHash: 'x', snapshot: snapshot('2027-01-04') });
  const out = await ensureBasicClassCalendar(input(), g.deps);
  assert.equal(out.reviews, 1);
  assert.equal(g.writes.length, 0);
});

test('a title edited on Google does not hold back the guests, and stays', async () => {
  const g = google([event('mine', '2027-01-04', { summary: 'AI Security (bring laptop)', location: 'Old room', extendedProperties: { private: { lmsClassOwner: owner } } })]);
  g.bindings.set('2027-01-04', { eventId: 'mine', owned: true, scheduleHash: 'x', snapshot: snapshot('2027-01-04', { location: 'Old room' }) });
  const out = await ensureBasicClassCalendar(input(), g.deps);
  assert.equal(out.reviews, 0);
  const now = g.remote.get('mine');
  assert.deepEqual([now.summary, now.location, guests(now)], ['AI Security (bring laptop)', 'Room A', ['learner@example.test']]);
});

test('another live run of the same course beside it does not block a class; an unexplained event still does', async () => {
  const other = event('other', '2027-01-04', { description: 'Course Title: AI Security Professional\nCourse Code: TGS-2023000001\nCourse Run ID: 1561594',
    start: { dateTime: '2027-01-04T18:00:00+08:00' }, end: { dateTime: '2027-01-04T22:00:00+08:00' } });
  const held = google([other], { separate: async () => new Set() });
  assert.equal((await ensureBasicClassCalendar(input(), held.deps)).reviews, 1);
  assert.equal(held.writes.length, 0);
  const g = google([other], { separate: async () => new Set(['other']) });
  const out = await ensureBasicClassCalendar(input(), g.deps);
  assert.deepEqual([out.created, out.reviews], [1, 0]);
  assert.ok(!g.writes.some(w => w.id === 'other'));
});

test('the event the TMS made for the booking is taken over by its course run; a cancelled one stays cancelled', async () => {
  const mine = () => event('booking', '2027-01-04', { extendedProperties: { private: { lmsClassOwner: 'older-key' } } });
  const held = google([mine()]);
  assert.equal((await ensureBasicClassCalendar(input(), held.deps)).reviews, 1, 'an owner the TMS has no record of');
  const g = google([mine()], { known: async eventId => ({ eventId, owned: true, scheduleHash: '', owner: 'older-key' }) });
  const out = await ensureBasicClassCalendar(input(), g.deps);
  assert.deepEqual([out.adopted, out.reviews, out.created], [1, 0, 0]);
  const cancelled = google([mine()], { known: async eventId => ({ eventId, owned: true, scheduleHash: '', owner: 'older-key', manuallyCancelled: true }) });
  assert.deepEqual((await ensureBasicClassCalendar(input(), cancelled.deps)).suppressedSessionKeys, ['2027-01-04']);
  assert.equal(cancelled.writes.length, 0);
});

test('the earlier code of a renewed course counts only on an event naming this course run', async () => {
  const old = (run: string) => event('old', '2027-01-04', { description: `Course Title: AI Security Professional\nCourse Code: TGS-2022000009\nCourse Run ID: ${run}` });
  const renewed = input({ courseCodeAliases: ['TGS-2022000009', 'TGS-2023000001'] });
  const g = google([old('1386857')]);
  assert.equal((await ensureBasicClassCalendar(renewed, g.deps)).adopted, 1);
  const other = google([old('1111111')]);
  assert.equal((await ensureBasicClassCalendar(renewed, other.deps)).adopted, 0);
});

test('a stuck update is emailed once a day for each class, in plain words', () => {
  const a = { key: 'a', courseRunId: '1386857', courseTitle: 'AI <Security>', startDate: '2027-01-04', reason: 'mapped_identity_conflict' };
  const b = { ...a, key: 'b', courseRunId: null, courseTitle: null, reason: null };
  assert.deepEqual(stuckUpdatesToSend([a, b], [stuckCalendarKey('a')]), [b]);
  assert.deepEqual(stuckUpdatesToSend([a, b], [stuckCalendarKey('a')], true), [a, b]);
  const html = stuckCalendarItemsHtml([a, b]);
  assert.match(html, /AI &lt;Security&gt;/);
  assert.match(html, /4 Jan 2027/);
  assert.match(html, /Website booking/);
  assert.ok(!html.includes('_'), 'no code names');
  assert.equal(calendarFailureText('ssg_sessions_unavailable'), 'TPGateway did not give the class sessions');
  assert.ok(ORDER_EMAIL_STAFF_KEYS.includes('calendar_update_failed'));
  for (const file of ['lib/orderIntake/orderIntakeSettings.ts', 'components/training-provider/OrderEnrolmentSettingsView.tsx'])
    assert.match(readFileSync(file, 'utf8'), /KEYS: OrderEmailKey\[\] = \[[^\]]*'calendar_update_failed'/, 'staff can edit its wording and recipients');
});

test('the class popup tells waiting, failed, checked and never checked apart', () => {
  const at = new Date('2027-01-02T00:00:00Z');
  assert.equal(calendarCheckState({ attempts: 0, last_result: null, applied_at: at, checked: false }).state, 'waiting');
  assert.deepEqual(calendarCheckState({ attempts: 4, last_result: 'mapped_event_cancelled', applied_at: at, checked: true }), { state: 'failed', detail: 'Mapped event cancelled' });
  assert.equal(calendarCheckState({ attempts: null, last_result: null, applied_at: at, checked: true }).state, 'ok');
  assert.equal(calendarCheckState({ attempts: null, last_result: null, applied_at: at, checked: false }).state, 'never');
  assert.equal(calendarCheckState({ attempts: null, last_result: null, applied_at: null, checked: false }).state, 'never');
});
