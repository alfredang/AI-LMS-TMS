import test from 'node:test';
import assert from 'node:assert/strict';
import { withdrawalBlocker, withdrawalSummary } from '../lib/reschedule/withdrawalRequestRule';

// User request 2026-12-21 (Class Withdrawal workflow): the learner leaves the class and the Admin
// Calendar; a class with nobody left is cancelled and its calendar events removed.

const t = { found: true, startDate: '2027-01-10', today: '2026-12-21', inClass: true, everInClass: true };

test('only a learner of a class that has not started is withdrawn by the form', () => {
  assert.equal(withdrawalBlocker(t), null);
  assert.match(withdrawalBlocker({ ...t, found: false }) || '', /not found/);
  assert.match(withdrawalBlocker({ ...t, inClass: false, everInClass: false }) || '', /not in this class/);
  assert.match(withdrawalBlocker({ ...t, startDate: '2026-12-21' }) || '', /already started/);
  assert.match(withdrawalBlocker({ ...t, startDate: null }) || '', /already started/);
});

test('a repeated request is not blocked: the learner is already off the class', () => {
  assert.equal(withdrawalBlocker({ ...t, inClass: false, startDate: '2026-12-01' }), null);
});

const base = { runId: 'R1', alreadyRemoved: false, classHasLearners: true, classCancelled: false };

test('the summary says what was done', () => {
  const plain = withdrawalSummary({ ...base, calendarGuest: 'removed from 2 event(s)' });
  assert.match(plain, /^Removed from class R1 in the LMS \(off the Admin Calendar\)\. Google Calendar guest removed from 2 event\(s\)\./);
  assert.match(plain, /TPGateway enrolment not cancelled/);
  const emptied = withdrawalSummary({ ...base, classHasLearners: false, classCancelled: true, classCalendar: 'removed 2' });
  assert.match(emptied, /Class R1 had no learner left and was cancelled; calendar events removed 2\./);
  assert.match(withdrawalSummary({ ...base, alreadyRemoved: true }), /^Already off class R1 in the LMS\.$/);
});
