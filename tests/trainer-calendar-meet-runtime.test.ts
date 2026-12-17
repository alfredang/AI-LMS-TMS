import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { enrichCalendarCourseDescription } from '../lib/calendar/courseInfoDescription';

// Substitute all operational dependencies before loading the trainer path.
const fixtureRequire = createRequire(path.join(process.cwd(), 'tests/trainer-calendar-meet-runtime.test.ts'));
const firstLink = 'https://meet.google.com/abc-defg-hij';
const secondLink = 'https://meet.google.com/klm-nopq-rst';
const calls: string[] = [], stored: string[] = [], invitations: string[] = [];
let failRefresh = false;
const run = { id: 'synthetic-run', course_run_id: '1361117', course_code: 'TGS-2022017524', title: 'Power Automate',
  course_code_aliases: [], virtual_meeting_link: 'https://meet.google.com/zzz-zzzz-zzz' };
const description = enrichCalendarCourseDescription('', { title: run.title, courseCode: run.course_code, courseRunId: run.course_run_id }).description;
const events = new Map<string, any>();
function substitute(name: string, exports: unknown) {
  const filename = fixtureRequire.resolve(name);
  fixtureRequire.cache[filename] = { id: filename, filename, loaded: true, exports } as NodeJS.Module;
}
substitute('../lib/db', { query: async (sql: string) => ({ rows: sql.includes('FROM course_run cr') ? [run]
  : sql.includes('FROM course_run_calendar_event') ? [...events.keys()].map(google_event_id => ({ google_event_id })) : [] }) });
const calendar = { events: {
  get: async ({ eventId }: { eventId: string }) => ({ data: structuredClone(events.get(eventId)) }),
  patch: async (params: any) => {
    // Trainer confirmation's only direct Calendar mutation remains adding the trainer as a guest,
    // with no Google notice (user rule, 2026-12-17).
    assert.deepEqual(Object.keys(params.requestBody), ['attendees']); assert.equal(params.sendUpdates, 'none');
    invitations.push(params.eventId); events.get(params.eventId).attendees = params.requestBody.attendees;
    return { data: {} };
  },
} };
substitute('../lib/calendar/calendarClient', { getCalendarClient: async () => ({ calendar, calendarId: 'synthetic-calendar' }) });
substitute('../lib/calendar/ensureClassCalendarEvent', {
  ensureClassCalendarEvent: async () => { calls.push('ensure'); return { created: 0, adopted: 0, kept: 2, errors: 0 }; },
  syncExistingCalendarCourseInfo: async (options: { courseRunId: string }) => {
    assert.equal(options.courseRunId, run.id); calls.push('refresh');
    if (failRefresh) throw new Error('synthetic failure');
    events.get('first').hangoutLink = firstLink; events.get('second').hangoutLink = secondLink;
    return { updated: 2 };
  },
  stampCalendarCourseInfo: async () => { throw new Error('complete fixture must not be stamped again'); },
});
substitute('../lib/calendar/meetLink', {
  collectRunCalendarEvents: async () => { calls.push('read'); return { meetLink: events.get('first').hangoutLink || null }; },
  storeRunMeetLink: async (_id: string, link: string) => { stored.push(link); return true; },
});
const { confirmTrainerOnCalendar } = fixtureRequire('../lib/calendar/confirmTrainerOnCalendar') as typeof import('../lib/calendar/confirmTrainerOnCalendar');
function reset() {
  calls.length = stored.length = invitations.length = 0; failRefresh = false; events.clear();
  for (const id of ['first', 'second']) events.set(id, { id, description, attendees: [] });
}

test('trainer confirmation delegates to the existing refresh, then stores only the canonical event link and sends invitations', async () => {
  reset(); const result = await confirmTrainerOnCalendar(run.id, 'trainer@example.test');
  assert.deepEqual(calls, ['ensure', 'refresh', 'read']); assert.deepEqual(stored, [firstLink]);
  assert.deepEqual(invitations, ['first', 'second']); assert.equal(result.meetLink, firstLink);
  assert.equal(result.descriptionsStamped, 2); assert.equal(events.get('second').hangoutLink, secondLink);
});

test('a failed shared refresh cannot invoke a second Meet creator or use a stale stored room', async () => {
  reset(); failRefresh = true;
  const result = await confirmTrainerOnCalendar(run.id, 'trainer@example.test');
  assert.deepEqual(calls, ['ensure', 'refresh', 'read']); assert.equal(result.meetLink, null);
  assert.equal(stored.length, 0); assert.equal(invitations.length, 2);
});
