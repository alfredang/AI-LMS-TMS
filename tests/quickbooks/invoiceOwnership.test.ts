import assert from 'node:assert/strict';
import test from 'node:test';
import { daInvoiceBelongsTo, caInvoiceBelongsTo } from '../../lib/quickbooks/invoiceOwnership';

const invoiceFor = (description: string) => ({ Line: [{ Description: description }] });

test('DA: a learner with a blank name never adopts an invoice on the same run', () => {
  const other = invoiceFor('Participant Name: Tan Ah Kow\nCourse Run: 1361797');
  assert.equal(daInvoiceBelongsTo(other, { traineeName: '', courseRunId: '1361797' }), false);
  assert.equal(daInvoiceBelongsTo(other, { traineeName: null, courseRunId: '1361797' }), false);
});

test('DA: matches by name and run when both are known', () => {
  const mine = invoiceFor('Participant Name: Ahmad bin Ali\nCourse Run: 1361797');
  assert.equal(daInvoiceBelongsTo(mine, { traineeName: 'Ahmad bin Ali', courseRunId: '1361797' }), true);
  assert.equal(daInvoiceBelongsTo(mine, { traineeName: 'Ahmad bin Ali', courseRunId: '999' }), false);
});

test('DA: an application or enrolment id on the invoice is conclusive on its own', () => {
  const sfc = invoiceFor('Application ID: APP-123');
  assert.equal(daInvoiceBelongsTo(sfc, { applicationId: 'APP-123', traineeName: '', courseRunId: '' }), true);
});

test('CA: requires the run id and at least one learner name', () => {
  const group = invoiceFor('1. Ahmad bin Ali (XXXXX123A)\nCourse Run: 1361797');
  assert.equal(caInvoiceBelongsTo(group, { courseRunId: '1361797', learnerNames: ['Ahmad bin Ali'] }), true);
  assert.equal(caInvoiceBelongsTo(group, { courseRunId: '1361797', learnerNames: ['Tan Ah Kow'] }), false);
  assert.equal(caInvoiceBelongsTo(group, { courseRunId: '', learnerNames: ['Ahmad bin Ali'] }), false);
});
