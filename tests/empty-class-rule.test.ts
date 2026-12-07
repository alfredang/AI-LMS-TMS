import assert from 'node:assert/strict';
import test from 'node:test';
import { decideEmptyClassAction, reinstateStatus, type RunPeople } from '../lib/class/emptyClassRule';

const empty: RunPeople = {
  classStatus: 'Confirmed', startsToday: true, autoCancelled: false,
  members: 0, presentMarks: 0, pendingRequests: 0, ssgEnrolments: 0,
};

test('an empty class on its start date is cancelled, whatever its open status', () => {
  assert.equal(decideEmptyClassAction(empty), 'cancel');
  assert.equal(decideEmptyClassAction({ ...empty, classStatus: 'Pending' }), 'cancel');
  assert.equal(decideEmptyClassAction({ ...empty, classStatus: 'Unconfirmed' }), 'cancel');
  assert.equal(decideEmptyClassAction({ ...empty, classStatus: null }), 'cancel');
});

test('an empty class that does not start today is left alone', () => {
  assert.equal(decideEmptyClassAction({ ...empty, startsToday: false }), null);
});

test('any one learner source keeps the class', () => {
  assert.equal(decideEmptyClassAction({ ...empty, members: 1 }), null);
  assert.equal(decideEmptyClassAction({ ...empty, presentMarks: 1 }), null);
  assert.equal(decideEmptyClassAction({ ...empty, pendingRequests: 1 }), null);
  assert.equal(decideEmptyClassAction({ ...empty, ssgEnrolments: 1 }), null);
});

test('an auto-cancelled class that gains a learner is reinstated', () => {
  const cancelled = { ...empty, classStatus: 'Cancelled', autoCancelled: true };
  assert.equal(decideEmptyClassAction(cancelled), null);
  assert.equal(decideEmptyClassAction({ ...cancelled, members: 1 }), 'reinstate');
  assert.equal(decideEmptyClassAction({ ...cancelled, startsToday: false, presentMarks: 2 }), 'reinstate');
});

test('a class cancelled by hand is never reinstated', () => {
  assert.equal(decideEmptyClassAction({ ...empty, classStatus: 'Cancelled', members: 5 }), null);
});

test('a reinstated class goes back to its previous open status', () => {
  assert.equal(reinstateStatus('Pending'), 'Pending');
  assert.equal(reinstateStatus(null), 'Confirmed');
  assert.equal(reinstateStatus('Cancelled'), 'Confirmed');
});
