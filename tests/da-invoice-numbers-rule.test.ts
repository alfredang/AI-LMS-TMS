import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DA_INVOICE_COLUMNS, invoiceIdBatches, invoiceNumberQuery, invoiceNumbersOf, isQboInvoiceId,
} from '../lib/directApplicationInvoiceNumbersRule';

test('each invoice has a column for its QuickBooks id and one for its number', () => {
  assert.deepEqual(DA_INVOICE_COLUMNS.grant, { id: 'grant_invoice_id', docNumber: 'grant_invoice_doc_number' });
  assert.deepEqual(DA_INVOICE_COLUMNS.sfc, { id: 'sfc_invoice_id', docNumber: 'sfc_invoice_doc_number' });
  const db = readFileSync('lib/db.ts', 'utf8');
  assert.match(db, /grant_invoice_doc_number: 'text'/);
  assert.match(db, /sfc_invoice_doc_number: 'text'/);
});

test('only QuickBooks ids go into the query, each once, in batches', () => {
  assert.equal(isQboInvoiceId('169034'), true);
  assert.equal(isQboInvoiceId("1' OR '1'='1"), false);
  assert.equal(isQboInvoiceId(''), false);
  assert.deepEqual(invoiceIdBatches(['1', ' 2 ', '1', 'x', null, '3'], 2), [['1', '2'], ['3']]);
  assert.equal(invoiceNumberQuery(['1', '2', "3'--"]), "SELECT Id, DocNumber FROM Invoice WHERE Id IN ('1', '2') MAXRESULTS 2");
});

test('QuickBooks answer: id to number, an invoice with no number left out', () => {
  const map = invoiceNumbersOf({ QueryResponse: { Invoice: [{ Id: '1', DocNumber: 'GRN-2612-130959' }, { Id: '2' }, { Id: '3', DocNumber: ' SFC-CA-2612-002583 ' }] } });
  assert.deepEqual([...map], [['1', 'GRN-2612-130959'], ['3', 'SFC-CA-2612-002583']]);
  assert.equal(invoiceNumbersOf({}).size, 0);
});

test('the flow saves both numbers when it makes the invoices, and every scheduled run fills the rest', () => {
  const flow = readFileSync('lib/autoEnrolDirectApplications.ts', 'utf8');
  assert.match(flow, /recordDaInvoiceNumber\(appId, enrolmentReference, 'grant', grantInvoice\.docNumber\)/);
  assert.match(flow, /recordDaInvoiceNumber\(appId, enrolmentReference, 'sfc', sfcInvoice\.docNumber\)/);
  assert.match(readFileSync('lib/directApplicationAutomation.ts', 'utf8'), /syncDaInvoiceNumbers\(\{ dryRun: false \}\)/);
  // The sync only reads QuickBooks: it never creates, updates or sends an invoice.
  const service = readFileSync('lib/directApplicationInvoiceNumbers.ts', 'utf8');
  assert.doesNotMatch(service, /qboCreate|qboSparseUpdate|qboSend|qboDelete/);
  // A grant invoice number also reaches the billing row Finance's table reads.
  assert.match(service, /UPDATE public\.invoice_jobs SET grn_doc_number = \$2/);
});

test("Finance's All Course Runs shows the grant and SkillsFuture Credit invoice numbers of a Direct Application", () => {
  const api = readFileSync('pages/api/finance/all-course-runs.ts', 'utf8');
  assert.match(api, /da_chk\.grant_invoice_doc_number/);
  assert.match(api, /da_chk\.sfc_invoice_doc_number AS sfc_invoice_doc_number/);
  assert.match(readFileSync('components/finance/AllCourseRunsView.tsx', 'utf8'), /r\.sfc_invoice_doc_number \|\| '-'/);
});
