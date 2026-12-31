import test from 'node:test';
import assert from 'node:assert/strict';
import { orderTracker, type OrderTrackerFacts } from '../lib/orderIntake/orderTrackerRule';

// User request, 2026-12-17: the storefront's admin order page shows which step a WSQ order is at.

const base: OrderTrackerFacts = {
  state: 'received', sponsorship: 'self', formKind: null, hasClass: false, courseRunId: null, formEmailedAt: null,
  formSubmittedAt: null, enrolledAt: null, calendarStatus: null, lastError: null, cancelledAt: null,
};
const statuses = (f: Partial<OrderTrackerFacts>) => orderTracker({ ...base, ...f }).steps.map((s) => `${s.key}:${s.status}`);

test('a new self-sponsored order waits for its class', () => {
  assert.deepEqual(statuses({}), ['received:done', 'class:current', 'form:waiting', 'submitted:waiting', 'enrol:waiting', 'calendar:waiting']);
});

test('a company order has the document check step', () => {
  const t = orderTracker({ ...base, sponsorship: 'company', formKind: 'company', hasClass: true, courseRunId: '1234567',
    formEmailedAt: 'x', formSubmittedAt: 'x', state: 'form_submitted' });
  assert.deepEqual(t.steps.map((s) => `${s.key}:${s.status}`),
    ['received:done', 'class:done', 'form:done', 'submitted:done', 'verified:current', 'enrol:waiting', 'calendar:waiting']);
  assert.match(t.steps[1].label, /1234567/);
  assert.equal(t.summary, 'Now: Documents checked by Finance and Operations');
});

test('a refused enrolment fails the enrol step with its checkpoint', () => {
  const t = orderTracker({ ...base, state: 'review', hasClass: true, formEmailedAt: 'x', formSubmittedAt: 'x',
    lastError: 'TPGateway did not enrol Tan (bad NRIC). Fix the details, then Retry.' });
  const enrol = t.steps.find((s) => s.key === 'enrol')!;
  assert.equal(enrol.status, 'failed');
  assert.equal(enrol.note, 'E4 Enrolled on TPGateway?');
  assert.equal(t.summary, 'Needs attention at E4 Enrolled on TPGateway?');
  assert.ok(!JSON.stringify(t).includes('Tan'), 'no learner name in the tracker');
});

test('a missing class fails the class step', () => {
  const t = orderTracker({ ...base, state: 'review', lastError: 'The order has no readable class date.' });
  assert.equal(t.steps.find((s) => s.key === 'class')!.status, 'failed');
  assert.equal(t.checkpoint, 'E2 Is the class ready in the TMS?');
});

test('an enrolled order on the calendar is complete; a cancelled one stops', () => {
  const done = orderTracker({ ...base, state: 'enrolled', hasClass: true, formEmailedAt: 'x', formSubmittedAt: 'x', enrolledAt: 'x', calendarStatus: 'admin_saved' });
  assert.ok(done.steps.every((s) => s.status === 'done'));
  assert.equal(done.summary, 'Enrolled and on the Admin Calendar');
  const cancelled = orderTracker({ ...base, state: 'cancelled', hasClass: true, cancelledAt: 'x' });
  assert.deepEqual(cancelled.steps.map((s) => s.status), ['done', 'done', 'skipped', 'skipped', 'skipped', 'skipped']);
  assert.equal(cancelled.summary, 'Order cancelled');
});
