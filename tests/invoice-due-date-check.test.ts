import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dueDateFor } from '../lib/quickbooks/invoiceDueDateRule';
import {
  buildDueDateEmail, checkInvoice, countByKind, EMAIL_TABLE_MAX, FINDING_HEADERS, findingFingerprint, findingRow, invoiceKind, invoiceRefs, kindLine,
  type ClassDates, type OpenInvoice,
} from '../lib/quickbooks/invoiceDueDateCheckRule';
import { SOP_FLOW_JOBS } from '../lib/sop/sopFlowStatusRule';

const src = (f: string) => readFileSync(f, 'utf8');
const INDIVIDUAL = 'WSQ Individual (Not for Company)';
const inv = (extra: Partial<OpenInvoice> = {}): OpenInvoice => ({
  id: '1', docNumber: 'GRN-2612-000001', customer: 'WSG', invoiceDate: '2026-12-01', dueDate: '2027-02-28', balance: 100, text: '', ...extra });
const cls = (extra: Partial<ClassDates> = {}): ClassDates => ({ runId: '1000001', start: '2026-12-29', end: '2026-12-30', cancelled: false, ...extra });

test('the four rules, counted from the right date', () => {
  const d = { invoiceDate: '2026-12-01', classStart: '2026-12-29', classEnd: '2026-12-30' };
  assert.equal(dueDateFor('company', d), '2026-12-31');
  assert.equal(dueDateFor('grant', d), '2027-02-28');
  assert.equal(dueDateFor('sfc', d), '2027-01-29');
  assert.equal(dueDateFor('individual', d), '2026-12-28');
  assert.throws(() => dueDateFor('grant', { classStart: '2026-12-29' }), /Invalid date/, 'a missing class end is never guessed');
});

test('an invoice falls under the rule of its number, then its customer', () => {
  const kind = (docNumber: string, customer = 'WSG') => invoiceKind({ docNumber, customer }, INDIVIDUAL);
  assert.equal(kind('GRN-2612-000001'), 'grant');
  assert.equal(kind('SFC-CA-2612-000001'), 'sfc');
  assert.equal(kind('SFEC-2026-0000001'), 'sfc');
  assert.equal(kind('TC26-1229-000001', INDIVIDUAL), 'individual');
  assert.equal(kind('TC26-1229-000002', 'Example Pte Ltd'), 'company');
});

test('the references an invoice carries, in its number or its lines', () => {
  const r = invoiceRefs({ docNumber: 'TC26-1229-000001', text: 'Course Run: 1000001\nEnrolment ID: ENR-2612-000001\nless Grant Ref #: GRN-2612-000009' });
  assert.deepEqual([r.grants, r.enrolments, r.printedRuns], [['GRN-2612-000009'], ['ENR-2612-000001'], ['1000001']]);
  assert.equal(invoiceRefs({ docNumber: 'SFC-CA-2612-000001', text: '' }).applicationId, 'CA-2612-000001');
  assert.equal(invoiceRefs({ docNumber: 'SFEC-2026-0000001', text: '' }).sfecClaimId, 'SFEC-2026-0000001');
});

test('right, too early, too late and no due date', () => {
  assert.equal(checkInvoice(inv(), 'grant', [cls()]), null);
  const early = checkInvoice(inv({ dueDate: '2026-12-31' }), 'grant', [cls()]);
  assert.equal(early?.issue, 'too_early');
  assert.equal(early?.expected, '2027-02-28');
  assert.equal(checkInvoice(inv({ dueDate: '2027-03-31' }), 'grant', [cls()])?.issue, 'too_late');
  assert.equal(checkInvoice(inv({ dueDate: null }), 'grant', [cls()])?.issue, 'no_due_date');
});

test('a company invoice needs no class', () => {
  assert.equal(checkInvoice(inv({ dueDate: '2026-12-31' }), 'company', []), null);
  assert.equal(checkInvoice(inv({ dueDate: '2027-01-30' }), 'company', [])?.expected, '2026-12-31');
});

test('two classes on record: either date is right, and with neither it is never guessed', () => {
  const two = [cls(), cls({ runId: '1000002', start: '2027-01-11', end: '2027-01-12' })];
  assert.equal(checkInvoice(inv({ dueDate: '2027-02-28' }), 'grant', two), null);
  assert.equal(checkInvoice(inv({ dueDate: '2027-03-13' }), 'grant', two), null);
  const f = checkInvoice(inv({ dueDate: '2026-12-31' }), 'grant', two);
  assert.equal(f?.issue, 'two_classes');
  assert.equal(f?.expected, null);
  assert.match(f!.note, /1000001 gives 2027-02-28; course run 1000002 gives 2027-03-13/);
});

test('no class date is reported, and a cancelled class is pointed out', () => {
  assert.equal(checkInvoice(inv(), 'grant', [])?.issue, 'class_not_found');
  assert.match(checkInvoice(inv({ dueDate: '2026-12-31' }), 'grant', [cls({ cancelled: true })])!.note, /class is Cancelled/);
});

test('an invoice is reported again only when its dates change', () => {
  const at = (dueDate: string, c = cls()) => findingFingerprint(checkInvoice(inv({ dueDate }), 'grant', [c])!);
  assert.equal(at('2026-12-31'), at('2026-12-31'));
  assert.notEqual(at('2026-12-31'), at('2027-01-31'));
  assert.notEqual(at('2026-12-31'), at('2026-12-31', cls({ end: '2027-01-12' })));
});

test('the email lists the new findings, points to the Excel file when there are more, and is not sent for none', () => {
  const findings = Array.from({ length: EMAIL_TABLE_MAX + 2 }, (_, i) => checkInvoice(inv({ id: String(i), docNumber: `GRN-2612-${String(i).padStart(6, '0')}`, dueDate: '2026-12-31', customer: '<b>x</b>' }), 'grant', [cls()])!);
  const counts = countByKind([...findings.map((finding) => ({ kind: 'grant' as const, finding })), { kind: 'grant', finding: null }]);
  assert.equal(buildDueDateEmail([], counts, 5), null);
  const mail = buildDueDateEmail(findings, counts, findings.length)!;
  assert.match(mail.subject, /32 invoices/);
  assert.match(mail.html, /attached Excel file lists all 32/);
  assert.match(mail.html, /has not changed any invoice/);
  assert.equal(kindLine(counts[0]), '33 open: 1 right, 32 due date too early');
  assert.equal(findingRow(findings[0]).length, FINDING_HEADERS.length);
});

test('the check never writes to QuickBooks, a preview saves nothing, and every run is on the Execution tab', () => {
  const code = src('lib/quickbooks/invoiceDueDateCheck.ts');
  assert.deepEqual([...code.matchAll(/action: '([a-z]+)'/g)].map((m) => m[1]), ['query']);
  assert.match(code, /const dryRun = options\.dryRun !== false;/);
  assert.match(code, /if \(!dryRun\) \{[\s\S]*INSERT INTO invoice_due_date_finding[\s\S]*DELETE FROM invoice_due_date_finding/);
  assert.match(code, /executionSteps/);
  assert.deepEqual(SOP_FLOW_JOBS['invoice-due-dates'], ['check_invoice_due_dates']);
  const scheduler = src('lib/scheduler/scheduler.ts');
  const at = scheduler.indexOf("id: 'check_invoice_due_dates'");
  assert.match(scheduler.slice(at, at + 1500), /cron_expression: '30 7 \* \* \*'[\s\S]*default_enabled: false/);
  assert.match(src('database/migrations/invoice_due_date_finding.sql'), /CREATE TABLE IF NOT EXISTS invoice_due_date_finding/);
  assert.match(src('pages/api/external/invoice-due-date-check.ts'), /withServiceAuth\(handler\)/);
});

test('the manual invoice form works the due date out and never takes a typed one', () => {
  const form = src('components/finance/QBInvoiceView.tsx');
  assert.match(form, /dueDateFor\(invoiceType,/);
  assert.doesNotMatch(form, /setDueDate|DueDate: dueDate \|\| undefined/);
});
