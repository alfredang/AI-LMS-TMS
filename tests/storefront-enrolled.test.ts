import test from 'node:test';
import assert from 'node:assert/strict';
import { storefrontEnrolledPayload, storefrontHasReport } from '../lib/orderIntake/storefrontEnrolled';

// User rule, 2026-12-17: once the learner is enrolled and on the Admin Calendar class, the TMS tells
// the storefront, which sets the order status to Enrolled; until then the order keeps Pending / Processing.
test('enrolled order items are reported to the storefront one entry per order', () => {
  const orders = storefrontEnrolledPayload([
    { id: 'a', order_number: '100042715', order_item_id: '50720', course_run_id: '1386178' },
    { id: 'b', order_number: '100042715', order_item_id: '50721', course_run_id: null },
    { id: 'c', order_number: '100042716', order_item_id: '50722', course_run_id: '1386179' },
    { id: 'd', order_number: '', order_item_id: '50723', course_run_id: null },
  ]);
  assert.deepEqual(orders, [
    { orderNumber: '100042715', orderItemIds: [50720, 50721], courseRunId: '1386178', intakeIds: ['a', 'b'] },
    { orderNumber: '100042716', orderItemIds: [50722], courseRunId: '1386179', intakeIds: ['c'] },
  ]);
});

test('an order is reported once the storefront has it; a refused or unknown answer is tried again', () => {
  for (const r of ['enrolled', 'already_enrolled', 'waiting', 'unchanged']) assert.equal(storefrontHasReport(r), true, r);
  for (const r of ['not_found', 'invalid', undefined]) assert.equal(storefrontHasReport(r), false, String(r));
});

test('the order flow reports enrolled orders to the storefront', async () => {
  const { readFileSync } = await import('node:fs');
  const flow = readFileSync('lib/orderIntake/orderIntake.ts', 'utf8');
  assert.match(flow, /reportEnrolledOrdersToStorefront\(\{ intakeIds: \[id\] \}\)/);
  const sql = readFileSync('database/migrations/order_intake.sql', 'utf8');
  assert.match(sql, /storefront_enrolled_at TIMESTAMPTZ/);
});
