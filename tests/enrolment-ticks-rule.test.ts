import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { distinctInvoices, shownInvoices, enrolTick, googleAnswer, googleTick, grantTick, invoiceTicks, sfcPaymentStatus, TICK_LEGEND, tickText } from '../lib/enrolment/enrolmentTicksRule';
import { netFeePayment, toInvoiceBalance, withNetFee } from '../lib/enrolment/netFeePaymentRule';

// User requests, 2026-12-25: Enrol, Grant, AC, GC, INV1-3 before the Cancel column, key facts on hover.
const none = { enrolled: true, billedBy: null, usesSfc: false } as const;

test('the legend explains every tick, in column order', () => {
  assert.deepEqual(TICK_LEGEND.map((l) => l.code), ['Enrol', 'Grant', 'AC', 'GC', 'INV1', 'INV2', 'INV3']);
});

test('an invoice named twice is one invoice, and the three kinds have their own tick', () => {
  const found = [
    { kind: 'net' as const, id: '900001', docNumber: null, source: 'direct' as const },
    { kind: 'net' as const, id: '900001', docNumber: 'TC26-1', source: 'billing' as const },
    { kind: 'net' as const, id: null, docNumber: 'GRN-0000-1', source: 'billing' as const },
  ];
  assert.deepEqual(distinctInvoices(found).map((i) => [i.kind, i.docNumber]), [['net', 'TC26-1'], ['grant', 'GRN-0000-1']]);
  const t = invoiceTicks(found, { ...none, grants: [{ id: 'GRN-0000-1', status: 'Grant Processing', amount: '350.00' }] });
  assert.equal(tickText(t.net), 'Invoice ID: TC26-1');
  assert.equal(tickText(t.grant), 'Invoice ID: GRN-0000-1. Grant Amount: $350.00. Grant Payment Status: Grant Processing');
  assert.equal(t.sfc.on, false);
});

test('a QuickBooks ID and a number with nothing else are shown as one invoice, and each is still cancelled', () => {
  const byId = { kind: 'grant' as const, id: '900002', docNumber: null, source: 'direct' as const };
  const byNumber = { kind: 'grant' as const, id: null, docNumber: 'GRN-2611-000001', source: 'billing' as const };
  for (const found of [[byId, byNumber], [byNumber, byId]]) {
    assert.equal(distinctInvoices(found).length, 2);
    const shown = shownInvoices(found);
    assert.deepEqual(shown.map((s) => [s.invoice.id, s.invoice.docNumber]), [['900002', 'GRN-2611-000001']]);
    assert.deepEqual(shown[0].parts, found);
  }
  assert.equal(shownInvoices([byId, byNumber, { ...byNumber, docNumber: 'GRN-2611-000002' }]).length, 3);
  assert.equal(shownInvoices([byId, { ...byId, id: '900003' }]).length, 2);
  assert.equal(shownInvoices([byId, { ...byNumber, kind: 'net', docNumber: 'TC26-1' }]).length, 2);
});

test('INV3 shows the SFC claim ID, amount and payment status, also before the invoice is made', () => {
  const claim = { id: '9000000001', amount: '312', status: null, paid: false, paidOn: null };
  const t = invoiceTicks([], { ...none, billedBy: 'direct', usesSfc: true, claim }).sfc;
  assert.equal(t.on, false);
  assert.deepEqual(t.facts.map((f) => f.label), ['SFC Claim ID', 'SFC Amount', 'SFC Payment Status']);
  assert.equal(t.facts[1].value, '$312.00');
  assert.match(t.note || '', /No invoice yet/);
  assert.equal(sfcPaymentStatus({ ...claim, status: 'Paid', paid: true, paidOn: '2026-12-04' }), 'Paid on 04/12/2026');
  assert.equal(sfcPaymentStatus({ ...claim, status: 'Cancelled', paid: true }), 'Cancelled');
  assert.equal(sfcPaymentStatus({ ...claim, status: 'Approved' }), 'Pending (Approved)');
});

test('a grant tick shows ID and amount; a cancelled grant is no grant', () => {
  assert.equal(tickText(grantTick([{ id: 'GRN-1', status: 'Completed', amount: '350' }], true)), 'Grant ID: GRN-1. Grant Amount: $350.00. Grant Status: Completed');
  assert.equal(grantTick([{ id: 'GRN-1', status: 'Cancelled', amount: '350' }], true).on, false);
  assert.match(tickText(grantTick([], true, '350.00')), /Subsidy on Application: \$350\.00/);
  assert.equal(enrolTick({ enrolmentId: ' ' }).on, false);
  assert.equal(enrolTick({ enrolmentId: 'ENR-1' }).facts[0].value, 'ENR-1');
});

test('GC is ticked only when the learner is on the event of every class day still to come', () => {
  const live = { days: ['2026-12-26', '2026-12-27'], events: [{ date: '2026-12-26', emails: ['A@x.sg'] }, { date: '2026-12-27', emails: [] }] };
  const partly = googleAnswer(live, ['a@x.sg'], '2026-12-25');
  assert.deepEqual(partly, { state: 'partly', missing: ['2026-12-27'] });
  assert.equal(googleTick(partly).on, false);
  assert.equal(googleAnswer(null, ['a@x.sg'], '2026-12-25').state, 'unknown');
});

test('the net fee payment follows the balance of INV1 in QuickBooks, never the grant or the credit', () => {
  const from = { invoiceId: '1', hasInvoice: true, reported: null, company: false };
  const inv = (TotalAmt: number, Balance: number, PrivateNote = '') => toInvoiceBalance({ TotalAmt, Balance, PrivateNote });
  assert.equal(netFeePayment(inv(195, 0), from).label, 'Paid');
  assert.equal(netFeePayment(inv(195, 195), from).label, 'Unpaid, $195.00 due');
  assert.equal(netFeePayment(inv(195, 95), from).state, 'part');
  assert.equal(netFeePayment(inv(0, 0), from).label, 'Nothing to pay');
  assert.equal(netFeePayment(inv(0, 0, 'Voided - x'), from).label, 'Invoice voided');
  // Paid on TPGateway, still open in QuickBooks: paid, and Finance is told.
  const paid = netFeePayment(inv(195, 195), { ...from, reported: 'Paid' });
  assert.equal(paid.state, 'paid');
  assert.match(paid.note || '', /still open in QuickBooks/);
  assert.equal(netFeePayment(undefined, { ...from, reported: 'Pending payment' }).label, 'Checking…');
  assert.equal(netFeePayment(null, from).state, 'unknown');
  assert.equal(netFeePayment(undefined, { ...from, invoiceId: null, hasInvoice: false }).label, 'No invoice yet');
  assert.equal(tickText(withNetFee({ on: true, facts: [{ label: 'Invoice ID', value: 'TC1' }] }, inv(195, 0), netFeePayment(inv(195, 0), from))),
    'Invoice ID: TC1. Net Fee: $195.00. Payment Status: Paid');
});

test('the table: Status after Run ID, the facts now on hover have no column, ticks right before Cancel', () => {
  const src = readFileSync('components/admin/ClassManagementViews.tsx', 'utf8');
  const head = src.slice(src.indexOf('Tick every learner shown'), src.indexOf('No enrolments found.'));
  const at = (h: string) => head.indexOf(`>${h}</th>`);
  assert.ok(at('Run ID') > 0 && at('Status') > at('Run ID') && at('Fee') > at('Status'));
  for (const gone of ['Grant ID', 'Grant Amt', 'Invoice #', 'Admin Calendar', 'SF Sub', 'SF Cr', 'Payable', 'SF Claim ID', 'Payment']) assert.equal(at(gone), -1, gone);
  assert.ok(at('Net Fee Payment') < head.indexOf('TICK_LEGEND.map') && head.indexOf('TICK_LEGEND.map') < at('Cancel'));
});
