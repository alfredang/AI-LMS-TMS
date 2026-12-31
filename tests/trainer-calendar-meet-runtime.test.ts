import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
const fixtureRequire = createRequire(path.join(process.cwd(), 'tests/trainer-calendar-meet-runtime.test.ts'));
const firstLink = 'https://meet.google.com/abc-defg-hij';
function substitute(name: string, exports: unknown) {
  const filename = fixtureRequire.resolve(name);
  fixtureRequire.cache[filename] = { id: filename, filename, loaded: true, exports } as NodeJS.Module;
}
const calls: string[] = [];
let present = true;
substitute('../lib/calendar/googleCalendarWriter', {
  flushCalendarStatus: async (id: string) => { calls.push(id); return { status: 'unchanged' }; },
});
substitute('../lib/calendar/runAttendees', {
  readRunGuests: async () => ({ days: ['first','second'], events: ['first','second'].map(date =>
    ({ date, emails: date === 'first' || present ? ['trainer@example.test'] : [] })) }),
});
substitute('../lib/calendar/meetLink', {
  runCalendarMeet: async () => { calls.push('read'); return { meetLink: firstLink }; },
});
const { confirmTrainerOnCalendar } = fixtureRequire('../lib/calendar/confirmTrainerOnCalendar');
test('trainer setup consumes only pending status work and reads the existing class Meet', async () => {
  const result = await confirmTrainerOnCalendar('run', 'Trainer@example.test');
  assert.equal(result.meetLink, firstLink);
  assert.equal(result.trainerAddedTo, 2);
  assert.deepEqual(calls.splice(0), ['run', 'read']);
  present = false;
  const partial = await confirmTrainerOnCalendar('run', 'trainer@example.test');
  assert.equal(partial.status, 'skipped');
  assert.equal(partial.meetLink, null);
  assert.deepEqual(calls, ['run']);
});
