import test from 'node:test';
import assert from 'node:assert/strict';
import { adminCalendarStatus } from '../lib/calendar/myCalendarRule';

// User rule 2026-12-14: the Admin Calendar shows only classes with a learner; colour by
// trainer and the Cancelled status, never by the stored Confirmed/Pending status.

test('a class with no learner is not shown, whatever its status or trainer', () => {
  for (const classStatus of ['Confirmed', 'Pending', 'Cancelled', null]) {
    assert.equal(adminCalendarStatus({ classStatus, hasLearners: false, hasTrainer: true }), null);
    assert.equal(adminCalendarStatus({ classStatus, hasLearners: false, hasTrainer: false }), null);
  }
});

test('learner + trainer = Confirmed (green), even when stored as Pending', () => {
  assert.equal(adminCalendarStatus({ classStatus: 'Confirmed', hasLearners: true, hasTrainer: true }), 'Confirmed');
  assert.equal(adminCalendarStatus({ classStatus: 'Pending', hasLearners: true, hasTrainer: true }), 'Confirmed');
});

test('learner + no trainer = Pending (orange), even when stored as Confirmed', () => {
  assert.equal(adminCalendarStatus({ classStatus: 'Confirmed', hasLearners: true, hasTrainer: false }), 'Pending');
  assert.equal(adminCalendarStatus({ classStatus: 'Pending', hasLearners: true, hasTrainer: false }), 'Pending');
});

test('learner + Cancelled = Cancelled (red), with or without a trainer', () => {
  assert.equal(adminCalendarStatus({ classStatus: 'Cancelled', hasLearners: true, hasTrainer: true }), 'Cancelled');
  assert.equal(adminCalendarStatus({ classStatus: ' Cancelled ', hasLearners: true, hasTrainer: false }), 'Cancelled');
});

// User rule 2026-12-14: a past class is only Confirmed (trainer assigned) or Cancelled; a
// past class with learners and no trainer most likely did not run and shows Cancelled.
test('past class: trainer = Confirmed, Cancelled or no trainer = Cancelled, never Pending', () => {
  assert.equal(adminCalendarStatus({ classStatus: 'Confirmed', hasLearners: true, hasTrainer: true, ended: true }), 'Confirmed');
  assert.equal(adminCalendarStatus({ classStatus: 'Cancelled', hasLearners: true, hasTrainer: false, ended: true }), 'Cancelled');
  assert.equal(adminCalendarStatus({ classStatus: 'Confirmed', hasLearners: true, hasTrainer: false, ended: true }), 'Cancelled');
  assert.equal(adminCalendarStatus({ classStatus: 'Pending', hasLearners: true, hasTrainer: false, ended: true }), 'Cancelled');
  assert.equal(adminCalendarStatus({ classStatus: 'Pending', hasLearners: true, hasTrainer: false, ended: false }), 'Pending');
  assert.equal(adminCalendarStatus({ classStatus: 'Confirmed', hasLearners: false, hasTrainer: true, ended: true }), null);
});
