import test from 'node:test';
import assert from 'node:assert/strict';
import { rescheduleSummary, shouldCancelOldClass } from '../lib/reschedule/rescheduleRequestRule';

// User request 2026-12-20 (Class Reschedule workflow): an old class with no learner left is
// cancelled; the new class with no trainer starts Trainer Assignment.

test('an emptied old class is cancelled; one with learners, already cancelled or ended is left alone', () => {
  assert.equal(shouldCancelOldClass({ hasLearners: false, classStatus: 'Confirmed', ended: false }), true);
  assert.equal(shouldCancelOldClass({ hasLearners: false, classStatus: null, ended: false }), true);
  assert.equal(shouldCancelOldClass({ hasLearners: true, classStatus: 'Confirmed', ended: false }), false);
  assert.equal(shouldCancelOldClass({ hasLearners: false, classStatus: ' cancelled ', ended: false }), false);
  assert.equal(shouldCancelOldClass({ hasLearners: false, classStatus: 'Pending', ended: true }), false);
});

const base = { currentRunId: 'R1', targetRunId: 'R2', alreadyMoved: false, calendarSynced: true,
  targetHasTrainer: true, oldClassHasLearners: true, oldClassCancelled: false };

test('the summary says what was done', () => {
  assert.equal(rescheduleSummary(base), 'Moved from class R1 to R2 in the LMS.');
  const full = rescheduleSummary({ ...base, targetHasTrainer: false, trainerInvite: 'sent', oldClassHasLearners: false,
    oldClassCancelled: true, oldClassCalendar: 'removed 2' });
  assert.match(full, /no trainer: Trainer Assignment \(sent\)/);
  assert.match(full, /Old class R1 had no learner left and was cancelled; calendar events removed 2\./);
});

test('a repeated request reads as already moved, and a calendar miss is said', () => {
  assert.match(rescheduleSummary({ ...base, alreadyMoved: true }), /^Already in class R2/);
  assert.match(rescheduleSummary({ ...base, calendarSynced: false }), /Google Calendar guests not updated yet/);
});
