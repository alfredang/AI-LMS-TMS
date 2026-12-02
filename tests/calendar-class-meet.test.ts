import test from 'node:test';
import assert from 'node:assert/strict';
import type { calendar_v3 } from 'googleapis';
import { ensureEventMeet } from '../lib/calendar/eventMeet';
import { enrichCalendarCourseDescription } from '../lib/calendar/courseInfoDescription';
import { planClassMeet, classMeetOf, refreshExistingCalendarCourseInfo, type CourseInfoRefreshDependencies, type CourseInfoRun } from '../lib/calendar/courseInfoRefresh';

/** One class, one Google Meet (user rule, 2026-12-02): day one's room is copied to every other session day. */

type Event = calendar_v3.Schema$Event;
const now = new Date('2026-12-01T08:15:00Z'); // 1 Dec 2026, 4:15 PM SGT
const dayOneLink = 'https://meet.google.com/abc-defg-hij';
const otherLink = 'https://meet.google.com/klm-nopq-rst';
const run: CourseInfoRun = { id: 'run', title: 'Power Automate', courseCode: 'TGS-2022017524', courseRunId: '1361117',
  startDate: '2026-12-02', endDate: '2026-12-04', active: true, sessionDates: ['2026-12-02', '2026-12-03', '2026-12-04'], mappings: [] };
const complete = enrichCalendarCourseDescription('', run, new Date('2026-11-30T13:09:00Z')).description;
const room = (link: string, requestId?: string): Event => ({ hangoutLink: link, conferenceData: {
  conferenceId: link.split('/').pop(), conferenceSolution: { key: { type: 'hangoutsMeet' }, name: 'Google Meet' },
  entryPoints: [{ entryPointType: 'video', uri: link }],
  ...(requestId ? { createRequest: { requestId, conferenceSolutionKey: { type: 'hangoutsMeet' }, status: { statusCode: 'success' } } } : {}) } });
const day = (n: 1 | 2 | 3, overrides: Event = {}): Event => ({ id: `day-${n}`, etag: 'before', status: 'confirmed', description: complete,
  start: { dateTime: `2026-12-0${n + 1}T09:30:00+08:00` }, end: { dateTime: `2026-12-0${n + 1}T17:30:00+08:00` },
  attendees: [{ email: 'synthetic@example.test', responseStatus: 'accepted' }], ...overrides });
const withRoom = (n: 1 | 2 | 3, link: string) => day(n, { ...room(link), description: `${complete}\n\nGoogle Meet: ${link}` });

function fixture(entries: Event[], source: CourseInfoRun = run) {
  const remote = new Map(entries.map(e => [e.id!, structuredClone(e)]));
  const storedLinks: [string, string][] = [];
  const creates: string[] = [], shares: { id: string; link: string; description?: string }[] = [], patches: string[] = [], recordings: string[] = [];
  let pending = false, version = 0;
  const get = async (id: string) => structuredClone(remote.get(id)!);
  const deps: CourseInfoRefreshDependencies = {
    runs: async () => [structuredClone(source)], events: async () => [...remote.values()].map(e => structuredClone(e)), get,
    lock: async (_id, fn) => fn(),
    patch: async (id, description, etag) => {
      assert.equal(etag, remote.get(id)!.etag); patches.push(id);
      remote.set(id, { ...remote.get(id), description, etag: `v${++version}` });
    },
    ensureMeet: e => ensureEventMeet(e, { calendarId: 'synthetic-calendar', get, wait: async () => {},
      request: async (id, etag, requestId) => {
        assert.equal(etag, remote.get(id)!.etag); creates.push(id);
        const link = creates.length === 1 ? dayOneLink : otherLink;
        remote.set(id, { ...remote.get(id), etag: `v${++version}`, ...(pending
          ? { conferenceData: { createRequest: { requestId, conferenceSolutionKey: { type: 'hangoutsMeet' }, status: { statusCode: 'pending' } } } }
          : room(link, requestId)) });
      } }),
    autoRecording: async link => { recordings.push(link); return { status: 'turned_on' }; },
    storeMeet: async (runId, link) => { storedLinks.push([runId, link]); },
    shareMeet: async (id, etag, conferenceData, description) => {
      assert.equal(etag, remote.get(id)!.etag);
      const link = conferenceData.entryPoints![0].uri!;
      shares.push({ id, link, description });
      remote.set(id, { ...remote.get(id), etag: `v${++version}`, hangoutLink: link, conferenceData: structuredClone(conferenceData),
        ...(description === undefined ? {} : { description }) });
    },
  };
  return { remote, deps, creates, shares, patches, recordings, storedLinks, pending: (value: boolean) => pending = value };
}
const links = (f: ReturnType<typeof fixture>) => [...f.remote.values()].map(e => e.hangoutLink);

test('a class with no room gets one Meet on day one and the same room on every other day', async () => {
  const f = fixture([day(3), day(1), day(2)]); // inventory order must not decide which day creates the room
  const result = await refreshExistingCalendarCourseInfo(f.deps, { now });
  assert.equal(result.errors, 0); assert.equal(result.conflicts, 0); assert.equal(result.updated, 3);
  assert.deepEqual(f.creates, ['day-1']);
  assert.deepEqual(f.shares.map(s => s.id), ['day-2', 'day-3']);
  assert.deepEqual(new Set(links(f)), new Set([dayOneLink]));
  for (const e of f.remote.values()) {
    assert.match(e.description!, /Google Meet: https:\/\/meet\.google\.com\/abc-defg-hij/);
    assert.equal((e.description!.match(/meet\.google\.com/g) || []).length, 1);
    assert.deepEqual(e.attendees, day(1).attendees);
  }
  assert.deepEqual(f.recordings, [dayOneLink]);
  assert.deepEqual(f.storedLinks, [['run', dayOneLink]]); // the class page shows the same one link
  const again = await refreshExistingCalendarCourseInfo(f.deps, { now: new Date('2026-12-01T11:00:00Z') });
  assert.equal(again.unchanged, 3); assert.equal(f.creates.length, 1); assert.equal(f.shares.length, 2);
});

test('later days that already hold their own rooms are moved to the day-one room, link in the description included', async () => {
  const f = fixture([withRoom(1, dayOneLink), withRoom(2, otherLink), withRoom(3, 'https://meet.google.com/uvw-xyza-bcd')]);
  const result = await refreshExistingCalendarCourseInfo(f.deps, { now });
  assert.equal(result.errors, 0); assert.equal(result.updated, 2); assert.equal(result.unchanged, 1);
  assert.deepEqual(f.creates, []); assert.deepEqual(f.shares.map(s => s.id), ['day-2', 'day-3']);
  assert.deepEqual(new Set(links(f)), new Set([dayOneLink]));
  for (const id of ['day-2', 'day-3']) {
    const e = f.remote.get(id)!;
    assert.doesNotMatch(e.description!, /klm-nopq-rst|uvw-xyza-bcd/);
    assert.match(e.description!, /Google Meet: https:\/\/meet\.google\.com\/abc-defg-hij/);
    assert.match(e.description!, /Updated: 01 Dec 2026, 4:15 PM SGT/);
    assert.equal((e.description!.match(/Auto-generated by LMS/g) || []).length, 1);
  }
  assert.deepEqual(result.details.filter(d => d.meetStatus).map(d => d.meetStatus), ['replaced', 'replaced']);
  assert.equal(f.remote.get('day-1')!.etag, 'before');
  assert.deepEqual(f.storedLinks, [['run', dayOneLink]]);
});

test('a room is never swapped on the day of the session; missing rooms are still filled', async () => {
  const today = new Date('2026-12-03T02:00:00Z'); // 3 Dec, 10 AM SGT: day two is in session
  const mapped = { ...run, mappings: [{ eventId: 'day-1', date: '2026-12-02' }, { eventId: 'day-2', date: '2026-12-03' }, { eventId: 'day-3', date: '2026-12-04' }] };
  const f = fixture([withRoom(1, dayOneLink), withRoom(2, otherLink), day(3)], mapped);
  // Day one is over and outside the inventory window; it is read through the class's mapping.
  f.deps.events = async () => ['day-2', 'day-3'].map(id => structuredClone(f.remote.get(id)!));
  const result = await refreshExistingCalendarCourseInfo(f.deps, { now: today });
  assert.equal(result.errors, 0);
  assert.equal(f.remote.get('day-2')!.hangoutLink, otherLink);
  assert.equal(f.remote.get('day-3')!.hangoutLink, dayOneLink);
  assert.deepEqual(f.creates, []); assert.deepEqual(f.shares.map(s => s.id), ['day-3']);
});

test('while the day-one room is still being created, the other days wait instead of creating rooms of their own', async () => {
  const f = fixture([day(1), day(2), day(3)]); f.pending(true);
  const first = await refreshExistingCalendarCourseInfo(f.deps, { now });
  assert.deepEqual(f.creates, ['day-1']); assert.deepEqual(f.shares, []);
  assert.equal(first.details.filter(d => d.reason === 'waiting_for_class_meet').length, 2);
  f.remote.set('day-1', { ...f.remote.get('day-1'), etag: 'resolved', ...room(dayOneLink, f.remote.get('day-1')!.conferenceData!.createRequest!.requestId!) });
  f.pending(false);
  const second = await refreshExistingCalendarCourseInfo(f.deps, { now });
  assert.equal(second.errors, 0); assert.deepEqual(f.creates, ['day-1']);
  assert.deepEqual(new Set(links(f)), new Set([dayOneLink]));
});

test('another provider, a pasted link and a single-day class are left as they are', async () => {
  const zoom = day(2, { conferenceData: { conferenceId: '99', conferenceSolution: { key: { type: 'addOn' }, name: 'Zoom' }, entryPoints: [{ entryPointType: 'video', uri: 'https://zoom.us/j/99' }] } });
  const pasted = day(3, { description: `${complete}\n\nGoogle Meet: ${otherLink}` });
  const f = fixture([withRoom(1, dayOneLink), zoom, pasted]);
  await refreshExistingCalendarCourseInfo(f.deps, { now });
  assert.deepEqual(f.shares, []); assert.deepEqual(f.creates, []);
  assert.deepEqual(f.remote.get('day-2')!.conferenceData, zoom.conferenceData);
  assert.equal(f.remote.get('day-3')!.description, pasted.description);
  const single = fixture([day(1)], { ...run, endDate: '2026-12-02', sessionDates: ['2026-12-02'] });
  assert.equal((await refreshExistingCalendarCourseInfo(single.deps, { now })).updated, 1);
  assert.deepEqual(single.creates, ['day-1']); assert.deepEqual(single.shares, []);
});

test('a second calendar event on day one joins the class room as well', async () => {
  const twin = { ...withRoom(1, otherLink), id: 'day-1-twin' };
  const f = fixture([withRoom(1, dayOneLink), twin, withRoom(2, otherLink)]);
  const result = await refreshExistingCalendarCourseInfo(f.deps, { now });
  assert.equal(result.errors, 0); assert.deepEqual(f.creates, []);
  assert.deepEqual(new Set(links(f)), new Set([dayOneLink]));
  assert.deepEqual(f.shares.map(s => s.id).sort(), ['day-1-twin', 'day-2']);
});

test('dry run reports the copies and replacements with no writes', async () => {
  const f = fixture([withRoom(1, dayOneLink), withRoom(2, otherLink), day(3)]);
  const before = structuredClone([...f.remote.values()]);
  const result = await refreshExistingCalendarCourseInfo(f.deps, { now, dryRun: true });
  assert.deepEqual(result.details.map(d => d.meetStatus), [undefined, 'would_replace', 'would_share'].filter(Boolean));
  assert.deepEqual([...f.remote.values()], before);
  assert.deepEqual([f.creates, f.shares, f.patches, f.recordings, f.storedLinks], [[], [], [], [], []]);
});

test('planClassMeet: attach, replace, wait and leave alone', () => {
  const meet = classMeetOf(withRoom(1, dayOneLink))!;
  assert.equal(meet.link, dayOneLink); assert.equal(meet.date, '2026-12-02');
  assert.equal(classMeetOf(day(1, { hangoutLink: dayOneLink })), null); // nothing to copy without conference details
  assert.equal(planClassMeet(day(2), meet, '2026-12-01')?.action, 'attach');
  assert.equal(planClassMeet(withRoom(2, otherLink), meet, '2026-12-01')?.action, 'replace');
  assert.equal(planClassMeet(withRoom(2, otherLink), meet, '2026-12-03'), null);
  assert.equal(planClassMeet(withRoom(2, dayOneLink), meet, '2026-12-01'), null);
  assert.equal(planClassMeet(withRoom(1, dayOneLink), meet, '2026-12-01'), null);
  assert.equal(planClassMeet(day(2), { creatorId: 'day-1' }, '2026-12-01')?.action, 'wait');
  assert.equal(planClassMeet(day(1), { creatorId: 'day-1' }, '2026-12-01'), null);
  assert.equal(planClassMeet(day(2), null, '2026-12-01'), null);
});
