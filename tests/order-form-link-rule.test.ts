import test from 'node:test';
import assert from 'node:assert/strict';
import { orderFormDestination } from '../lib/orderIntake/storefrontLinkRule';
import { waitingForRenewalReason } from '../lib/orderIntake/orderIntakeRule';

// Order 100043091, 2026-12-29: a company opened the form link of its registration email while the class
// waited for the course's SSG renewal, and the company form told it the link was not valid.

const order = { state: 'class_pending', sponsorship: 'company', formKind: null, token: 'tok', courseRunUuid: null as string | null, cancelled: false };

test('no form opens before the class is there, company or personal', () => {
  assert.deepEqual(orderFormDestination(order), { kind: 'wait', reason: 'class_pending' });
  assert.deepEqual(orderFormDestination({ ...order, sponsorship: 'self' }), { kind: 'wait', reason: 'class_pending' });
  assert.deepEqual(orderFormDestination({ ...order, state: 'review' }), { kind: 'wait', reason: 'class_pending' });
});

test('with the class, each order opens its own form', () => {
  const ready = { ...order, state: 'form_sent', courseRunUuid: 'run' };
  assert.deepEqual(orderFormDestination(ready), { kind: 'form', url: '/company-enrol/tok' });
  assert.deepEqual(orderFormDestination({ ...ready, ibf: true }), { kind: 'form', url: '/ibf-company-enrol/tok' });
  assert.deepEqual(orderFormDestination({ ...ready, sponsorship: 'self' }), { kind: 'form', url: '/enrol/run?order=tok' });
});

test('a cancelled, unfunded or unknown order keeps its own answer', () => {
  assert.deepEqual(orderFormDestination({ ...order, cancelled: true }), { kind: 'closed', reason: 'cancelled' });
  assert.deepEqual(orderFormDestination({ ...order, state: 'skipped' }), { kind: 'closed', reason: 'not_funded' });
  assert.deepEqual(orderFormDestination(null), { kind: 'wait', reason: 'not_received' });
});

test('staff read why the class is not there', () => {
  const why = waitingForRenewalReason('TGS-2020505545', '2027-01-13', '2026-09-14', 'Processing');
  assert.match(why, /funding period ended on 2026-09-14/);
  assert.match(why, /Renewal status: Processing/);
  assert.match(waitingForRenewalReason('TGS-1', '2027-01-13', '2026-09-14', null), /Renewal status: not set/);
});
