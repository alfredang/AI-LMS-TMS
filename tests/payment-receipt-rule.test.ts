/**
 * Receipt Agentic Flow (user request, 2026-12-29): a learner's invoice is paid when QuickBooks holds a
 * Payment on it (the scheduled check) or staff press Paid; QuickBooks' receipt goes to the learner once and
 * onto their Billing History. Rule: lib/finance/paymentReceiptRule.ts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  changedPaymentsQuery, invoicePaidLabel, invoicePaymentIds, isVoidedPayment, markPaidPlan, paymentBody, paymentInvoiceLines,
  receiptDetailsHtml, receiptDueByItself, receiptEmailState, receiptNumber, receiptPdfName,
} from '../lib/finance/paymentReceiptRule';
import { SOP_FLOW_JOBS } from '../lib/sop/sopFlowStatusRule';
import { SOP_EMAILS } from '../lib/sop/sopEmailRule';
import { NO_EXECUTION_RECORD } from '../lib/sop/workflowExecutionRule';
import { EMAIL_TEAM_CC } from '../lib/staffTeams/staffTeamRule';
import { DEFAULT_ORDER_EMAIL_TEMPLATES, ORDER_EMAIL_REQUIRED_VARIABLE, ORDER_EMAIL_VARIABLES, renderOrderEmail } from '../lib/orderIntake/orderIntakeRule';
import { RECEIPT_PHASES } from '../components/training-provider/financeFlowPhases';

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

const payment = (over: Record<string, unknown> = {}) => ({
  Id: '4821', TxnDate: '2026-12-29', TotalAmt: 327, PaymentRefNum: 'PN-7781', PaymentMethodRef: { value: '3', name: 'PayNow' },
  Line: [{ Amount: 327, LinkedTxn: [{ TxnId: '900', TxnType: 'Invoice' }] }], ...over,
});
const invoice = (over: Record<string, unknown> = {}) => ({ Id: '900', TotalAmt: 327, Balance: 327, CustomerRef: { value: '55' }, LinkedTxn: [], ...over });

test('a QuickBooks payment gives one line per invoice it pays, with its date, reference and method', () => {
  assert.deepEqual(paymentInvoiceLines(payment()), [{ paymentId: '4821', invoiceId: '900', amount: 327, date: '2026-12-29', reference: 'PN-7781', method: 'PayNow' }]);
  const two = paymentInvoiceLines(payment({ TotalAmt: 500, Line: [
    { Amount: 327, LinkedTxn: [{ TxnId: '900', TxnType: 'Invoice' }] }, { Amount: 173, LinkedTxn: [{ TxnId: '901', TxnType: 'Invoice' }] },
    { Amount: 50, LinkedTxn: [{ TxnId: '77', TxnType: 'CreditMemo' }] },
  ] }));
  assert.deepEqual(two.map((l) => [l.invoiceId, l.amount]), [['900', 327], ['901', 173]]);
});

test('a voided payment is never a receipt', () => {
  const voided = payment({ TotalAmt: 0, Line: [], PrivateNote: 'Voided' });
  assert.equal(isVoidedPayment(voided), true);
  assert.deepEqual(paymentInvoiceLines(voided), []);
  assert.equal(isVoidedPayment(payment()), false);
});

test('the scheduled check receipts only payments dated on or after its first real run', () => {
  assert.equal(receiptDueByItself({ date: '2026-12-29' }, '2026-12-29'), true);
  assert.equal(receiptDueByItself({ date: '2026-12-28' }, '2026-12-29'), false, 'an old payment is left for the Paid button');
  assert.equal(receiptDueByItself({ date: null }, '2026-12-29'), false);
  assert.equal(receiptDueByItself({ date: '2026-12-29' }, null), false, 'no first-run date, nothing by itself');
});

test('the QuickBooks query takes an ISO time only', () => {
  assert.match(changedPaymentsQuery('2026-12-22T00:00:00Z', 501), /FROM Payment WHERE MetaData\.LastUpdatedTime >= '2026-12-22T00:00:00Z'.*STARTPOSITION 501 MAXRESULTS 500/);
  assert.throws(() => changedPaymentsQuery("2026' OR '1'='1"));
});

test('Paid on an invoice: uses the payment QuickBooks has, else asks to record the open balance', () => {
  assert.deepEqual(markPaidPlan(invoice({ Balance: 0, LinkedTxn: [{ TxnId: '4821', TxnType: 'Payment' }] }), false), { action: 'use_existing', paymentIds: ['4821'], balance: 0 });
  assert.deepEqual(markPaidPlan(invoice(), false), { action: 'record', balance: 327, total: 327, paymentIds: [] });
  // Part paid: the balance is recorded, and the earlier payment is receipted too.
  assert.deepEqual(markPaidPlan(invoice({ Balance: 100, LinkedTxn: [{ TxnId: '4700', TxnType: 'Payment' }] }), false), { action: 'record', balance: 100, total: 327, paymentIds: ['4700'] });
});

test('Paid is refused for a voided, nil or credit-note-settled invoice, and for one QuickBooks does not have', () => {
  for (const [inv, voided, word] of [
    [invoice(), true, /voided/], [invoice({ TotalAmt: 0, Balance: 0 }), false, /nil/],
    [invoice({ Balance: 0, LinkedTxn: [{ TxnId: '9', TxnType: 'CreditMemo' }] }), false, /credit note/], [null, false, /does not have/],
  ] as const) {
    const plan = markPaidPlan(inv, voided);
    assert.equal(plan.action, 'refuse');
    assert.match((plan as { reason: string }).reason, word);
  }
  assert.deepEqual(invoicePaymentIds(invoice({ LinkedTxn: [{ TxnId: '1', TxnType: 'Payment' }, { TxnId: '1', TxnType: 'Payment' }, { TxnId: '2', TxnType: 'Estimate' }] })), ['1']);
});

test('the recorded payment is the open balance against that invoice and says who marked it', () => {
  const body = paymentBody({ invoice: invoice(), balance: 327, date: '2026-12-29', reference: ' PN-7781 ', markedBy: 'Finance Officer' }) as any;
  assert.deepEqual(body.CustomerRef, { value: '55' });
  assert.equal(body.TotalAmt, 327);
  assert.equal(body.TxnDate, '2026-12-29');
  assert.equal(body.PaymentRefNum, 'PN-7781');
  assert.deepEqual(body.Line, [{ Amount: 327, LinkedTxn: [{ TxnId: '900', TxnType: 'Invoice' }] }]);
  assert.match(body.PrivateNote, /Marked paid on the TMS by Finance Officer/);
  assert.equal('DepositToAccountRef' in body, false, 'the deposit account is QuickBooks\' default');
  assert.equal((paymentBody({ invoice: invoice(), balance: 1, date: '2026-12-29', reference: 'x'.repeat(40) }) as any).PaymentRefNum.length, 21);
  assert.throws(() => paymentBody({ invoice: invoice(), balance: 0, date: '2026-12-29' }));
  assert.throws(() => paymentBody({ invoice: invoice(), balance: 5, date: '29/12/2026' }));
  assert.throws(() => paymentBody({ invoice: invoice({ CustomerRef: null }), balance: 5, date: '2026-12-29' }));
});

test('receipt number, file name, email state and the page label', () => {
  assert.equal(receiptNumber({ reference: 'PN-7781', invoiceNo: 'TC26-1229-166607', paymentId: '4821' }), 'PN-7781');
  assert.equal(receiptNumber({ reference: '', invoiceNo: 'TC26-1229-166607', paymentId: '4821' }), 'TC26-1229-166607-R4821');
  assert.equal(receiptPdfName('TC26/1229', '4821'), 'Receipt_TC26_1229_4821.pdf');
  assert.equal(receiptEmailState({ emailedAt: null, learnerEmail: 'a@example.com' }), 'ready');
  assert.equal(receiptEmailState({ emailedAt: new Date(), learnerEmail: 'a@example.com' }), 'sent');
  assert.equal(receiptEmailState({ emailedAt: null, learnerEmail: '' }), 'no_email');
  assert.equal(invoicePaidLabel({ receipts: 0, emailed: 0 }), 'No payment on record');
  assert.equal(invoicePaidLabel({ receipts: 1, emailed: 0 }), 'Paid');
  assert.equal(invoicePaidLabel({ receipts: 2, emailed: 2 }), 'Paid, receipt sent');
});

test('the receipt email is a template: learner To, Finance team Cc, details escaped', () => {
  const key = 'payment_receipt_learner';
  assert.deepEqual(EMAIL_TEAM_CC[key], ['finance']);
  assert.equal(ORDER_EMAIL_REQUIRED_VARIABLE[key]?.name, 'RECEIPT_DETAILS');
  const details = receiptDetailsHtml({ receiptNo: 'R<1>', invoiceNo: 'TC26-1229-166607', amount: 327, date: '2026-12-29', method: 'PayNow', enrolmentId: 'ENR-1' });
  assert.match(details, /R&lt;1&gt;/);
  assert.match(details, /S\$327\.00/);
  assert.match(details, /29 Dec 2026/);
  const mail = renderOrderEmail(DEFAULT_ORDER_EMAIL_TEMPLATES[key], { LEARNER_NAME: 'Tan <b>', COURSE_TITLE: 'Course', INVOICE_NUMBER: 'TC26-1229-166607', RECEIPT_DETAILS: details });
  assert.match(mail.html, /Tan &lt;b&gt;/);
  assert.match(mail.html, /<table/, 'RECEIPT_DETAILS is the TMS\'s own HTML');
  assert.match(mail.subject, /TC26-1229-166607/);
  for (const v of DEFAULT_ORDER_EMAIL_TEMPLATES[key].body.match(/\{[A-Z_]+\}/g) || []) assert.ok(ORDER_EMAIL_VARIABLES[key].includes(v.slice(1, -1)), v);
  assert.ok(SOP_EMAILS.receipt.some((e) => (e.cc as any)?.template === key));
});

test('the workflow has its job, its executions and a chart that draws both triggers', () => {
  assert.deepEqual(SOP_FLOW_JOBS.receipt, ['check_invoice_payments']);
  assert.equal(NO_EXECUTION_RECORD.receipt, undefined);
  assert.match(src('lib/sop/workflowExecutions.ts'), /receipt: \[receipts\]/);
  const scheduler = src('lib/scheduler/scheduler.ts');
  const job = scheduler.slice(scheduler.indexOf("id: 'check_invoice_payments'"), scheduler.indexOf("id: 'sync_course_availability'"));
  assert.match(job, /default_enabled: false/, 'tenant opt-in: it emails learners');
  assert.match(job, /api_endpoint: '\/api\/external\/payment-receipts'/);
  // The check runs at night only, 1 AM to 6 AM SGT (user request, 2027-01-01).
  assert.match(job, /cron_expression: '0 1-6 \* \* \*'/);
  const titles = RECEIPT_PHASES.flatMap((p) => p.nodes.map((n) => n.title)).join(' | ');
  assert.match(titles, /check the payments in QuickBooks/);
  assert.match(titles, /press Paid on the invoice/);
  assert.match(titles, /Email the receipt to the learner/);
  assert.match(titles, /Billing History/);
});

test('the service keeps the safety rules of the flow', () => {
  const service = src('lib/finance/paymentReceipts.ts');
  // The scheduled check never records a payment: only Paid on the invoice does, after staff confirm.
  assert.equal(service.match(/qboCreatePayment\(/g)?.length, 1);
  assert.match(service, /if \(!input\.recordPayment\) return \{ ok: false, needsPayment: true/);
  assert.match(service, /withInvoiceLock/);
  // One receipt per payment and invoice, the email claimed before it leaves, the loop stoppable.
  assert.match(service, /UNIQUE \(qbo_payment_id, qbo_invoice_id\)/);
  assert.match(service, /email_claimed_at = NOW\(\)/);
  assert.match(service, /await runStopRequested\(\)/);
  assert.match(service, /ccWithTeams\('payment_receipt_learner'/);
  // The external route previews unless told otherwise; the page route is staff only; the PDF link is signed.
  assert.match(src('pages/api/external/payment-receipts.ts'), /dryRun: !\(input\.dryRun === false/);
  assert.match(src('pages/api/finance/payment-receipts.ts'), /roles: \['admin', 'trainingProvider', 'finance'\]/);
  assert.match(src('pages/api/public/receipt/[id].ts'), /receiptSignatureValid\(id, req\.query\.k\)/);
  // The twin migration holds the same table, and no NRIC or phone column.
  const twin = src('database/migrations/payment_receipt.sql');
  for (const col of service.slice(service.indexOf('CREATE TABLE IF NOT EXISTS payment_receipt'), service.indexOf('CREATE INDEX')).match(/^\s{2}(\w+)\s+[A-Z]/gm) || []) {
    assert.ok(twin.includes(col.trim().split(/\s+/)[0]), col);
  }
  assert.doesNotMatch(twin, /nric|phone|mobile/i.test(twin.replace(/Holds no NRIC and no phone number\./, '')) ? /nric|phone|mobile/i : /$^/);
  assert.match(src('pages/api/billing/billing-history.ts'), /type: 'Receipt'/);
});
