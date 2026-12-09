import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTrainerAttendee, sessionHasStarted, sgtTodayYmd, toYmd } from '../lib/attendance/ssgTickRule';

test('sgtTodayYmd is the Singapore date', () => {
  // 2026-12-08 17:30 UTC = 2026-12-09 01:30 SGT
  assert.equal(sgtTodayYmd(new Date('2026-12-08T17:30:00Z')), '20261209');
  assert.equal(sgtTodayYmd(new Date('2026-12-08T15:59:00Z')), '20261208');
});

test('toYmd reads SSG and ISO session dates', () => {
  assert.equal(toYmd('20261208'), '20261208');
  assert.equal(toYmd('2026-12-08'), '20261208');
  assert.equal(toYmd(''), null);
  assert.equal(toYmd(null), null);
});

test('only sessions that have started are synced (run 1362625, day 2)', () => {
  const today = '20261209';
  assert.equal(sessionHasStarted('20261208', today), true);  // S2, Day 1 PM: was never copied
  assert.equal(sessionHasStarted('20261209', today), true);  // S3, today
  assert.equal(sessionHasStarted('20261210', today), false); // tomorrow
  assert.equal(sessionHasStarted(undefined, today), true);   // no date: sync it
});

test('the trainer\'s own SSG sign-in is not a learner\'s attendance', () => {
  assert.equal(isTrainerAttendee({ trainee: { attendeeType: 'Trainer', name: 'FOO KUEK SUN' } }), true);
  assert.equal(isTrainerAttendee({ trainee: { attendeeType: 'Assessor' } }), true);
  assert.equal(isTrainerAttendee({ trainee: { attendeeType: 'Trainee', name: 'LAI HOE KEAT' } }), false);
  assert.equal(isTrainerAttendee({ nric: 'S0000000A', status: 'Confirmed' }), false);
});
