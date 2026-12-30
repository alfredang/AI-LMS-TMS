import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CA_MAIN_TERM_NAME, DA_MAIN_DUE_DAYS_BEFORE_START, GRANT_DUE_DAYS_AFTER_COURSE_END, SFEC_DUE_DAYS_AFTER_COURSE_END,
  DA_SFC_DUE_DAYS_AFTER_COURSE_END, addDaysYmd, daMainDueDate, dueAfterCourseEnd,
} from '../lib/quickbooks/invoiceDueDateRule';

// User rules, 2026-12-24: the due dates of the six Direct Application and Company Application invoices.

test('the day counts are the agreed ones', () => {
  assert.equal(CA_MAIN_TERM_NAME, '30 Days Term');
  assert.equal(DA_MAIN_DUE_DAYS_BEFORE_START, 1);
  assert.equal(GRANT_DUE_DAYS_AFTER_COURSE_END, 60);
  assert.equal(SFEC_DUE_DAYS_AFTER_COURSE_END, 30);
  assert.equal(DA_SFC_DUE_DAYS_AFTER_COURSE_END, 30);
});

test('Direct Application main invoice: the day before the class starts (25 Dec 2026 -> 24 Dec 2026)', () => {
  assert.equal(daMainDueDate('2026-12-25'), '2026-12-24');
  assert.equal(daMainDueDate('2027-01-01'), '2026-12-31');
  assert.equal(daMainDueDate('2026-03-01'), '2026-02-28');
  assert.equal(daMainDueDate('2028-03-01'), '2028-02-29'); // leap year
});

test('grant invoices: 60 days after the course end date', () => {
  assert.equal(dueAfterCourseEnd('2026-12-29', GRANT_DUE_DAYS_AFTER_COURSE_END), '2027-02-27');
  assert.equal(dueAfterCourseEnd('2026-11-30', GRANT_DUE_DAYS_AFTER_COURSE_END), '2027-01-29');
});

test('SFEC and SkillsFuture Credit invoices: 30 days after the course end date', () => {
  assert.equal(dueAfterCourseEnd('2026-12-29', SFEC_DUE_DAYS_AFTER_COURSE_END), '2027-01-28');
  assert.equal(dueAfterCourseEnd('2026-12-31', DA_SFC_DUE_DAYS_AFTER_COURSE_END), '2027-01-30');
});

test('a timestamp is read by its date part, and nothing is guessed', () => {
  assert.equal(addDaysYmd('2026-12-25T00:00:00.000Z', -1), '2026-12-24');
  assert.throws(() => daMainDueDate(null), /Invalid date/);
  assert.throws(() => dueAfterCourseEnd('', 60), /Invalid date/);
  assert.throws(() => dueAfterCourseEnd('25/12/2026', 60), /Invalid date/);
});

test('a class date stored as YYYYMMDD (TPGateway, da_application text) or DD-MM-YYYY is read, not refused', () => {
  // 2026-12-30 invoice refusal: course start "20261230" stored as text on the Direct Application row.
  assert.equal(daMainDueDate('20261230'), '2026-12-29');
  assert.equal(daMainDueDate('30-12-2026'), '2026-12-29');
  assert.equal(addDaysYmd('20261231', 30), '2027-01-30');
  assert.equal(dueAfterCourseEnd('31-12-2026', DA_SFC_DUE_DAYS_AFTER_COURSE_END), '2027-01-30');
  assert.equal(daMainDueDate('20270101'), '2026-12-31');
});

test('no company or direct application invoice hardcodes a due date or the old terms', () => {
  const files = [
    'lib/quickbooks/createCompanyApplicationInvoice.ts',
    'lib/quickbooks/createCompanyApplicationGrantInvoice.ts',
    'lib/quickbooks/createCompanyApplicationSfecInvoice.ts',
    'lib/quickbooks/createDirectApplicationInvoice.ts',
    'lib/quickbooks/createDirectApplicationGrantInvoice.ts',
    'lib/quickbooks/createDirectApplicationSfcInvoice.ts',
  ];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /14 Days Term|35 Days Term|25 Days SFC|Due on receipt|CA_GRANT_DUE_DAYS|CA_DUE_DAYS/, f);
  }
  // Direct Application invoices select no Terms at all.
  for (const f of files.slice(3)) {
    assert.doesNotMatch(readFileSync(f, 'utf8'), /SalesTermRef/, f);
  }
  // The company main invoice is the only one with a Terms dropdown selection.
  assert.match(readFileSync('lib/quickbooks/createCompanyApplicationInvoice.ts', 'utf8'), /SalesTermRef: \{ value: term\.id \}/);
});

test('an individual pays by the day before the class starts, SkillsFuture Credit or not (user rule, 2026-12-26)', () => {
  // The class end + 30 days for an invoice with a SkillsFuture Credit line (2026-12-24) is gone: the credit has its own invoice.
  assert.match(readFileSync('lib/quickbooks/createDirectApplicationInvoice.ts', 'utf8'), /const dueDate = daMainDueDate\(app\.course_start_date\);/);
  // The class's start date first; the application's date only when the class has none (run 1423728, 2026-12-28).
  assert.match(readFileSync('lib/services/invoiceJobProcessor.ts', 'utf8'), /const mainDueDate = daMainDueDate\(ctx\.startDate \?\? \(hasDa \? ymdOfDbDate\(da\.course_start_date\) : null\)\);/);
  for (const f of ['lib/quickbooks/invoiceDueDateRule.ts', 'lib/quickbooks/createDirectApplicationInvoice.ts', 'lib/services/invoiceJobProcessor.ts']) {
    assert.doesNotMatch(readFileSync(f, 'utf8'), /nonDaMainDueDate/, f);
  }
});
