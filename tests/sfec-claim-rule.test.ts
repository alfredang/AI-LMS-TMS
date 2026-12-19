import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DEFAULT_ORDER_EMAIL_TEMPLATES, ORDER_EMAIL_REQUIRED_VARIABLE, ORDER_EMAIL_STAFF_KEYS, ORDER_EMAIL_VARIABLES, renderOrderEmail } from '../lib/orderIntake/orderIntakeRule';
import { EMAIL_TEAM_CC, EMAIL_TEAM_TO_FALLBACK } from '../lib/staffTeams/staffTeamRule';
import path from 'node:path';
import { SFEC_CLAIM_STATUSES, normaliseSfecClaim, sfecAmount, sfecDate, sfecStatusCounts } from '../lib/finance/sfecClaimRule';
import { companyInvoiceCarriesOffset, planSfecDeduction, sfecBillableTrainees, sfecInvoiceBlocker, sfecInvoiceTotal, sfecItemName, sfecLineFields } from '../lib/finance/sfecInvoiceRule';

// User request, 2026-12-17: Finance records an employer's Enhanced SFEC claim (claim ID, course run,
// employer, trainees by enrolment ID) because SSG has no API for it.

const read = (file: string) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

const claim = {
  claimId: ' sfec-2026-0000380 ', claimStatus: 'processed', courseRunId: '1414798', courseCode: 'tgs-2026065050',
  courseTitle: 'Microsoft Copilot for Finance', courseStartDate: '2026-12-07', courseEndDate: '2026-12-15',
  employerName: 'Example Pte. Ltd.', offsetAmount: '', availableForPayout: '', amountDisbursed: '0',
  trainees: [{ enrolmentId: 'enr-2611-095671', traineeName: 'Learner One', claimAmount: '$600.00', claimStatus: 'Requested Payout' }, {}],
};

test('a claim is tidied: IDs upper case, empty trainee rows dropped, blank offset = the trainees total', () => {
  const r = normaliseSfecClaim(claim);
  assert.ok(r.ok);
  assert.equal(r.claim.claimId, 'SFEC-2026-0000380');
  assert.equal(r.claim.claimStatus, 'Processed');
  assert.equal(r.claim.courseCode, 'TGS-2026065050');
  assert.equal(r.claim.trainees.length, 1);
  assert.equal(r.claim.trainees[0].enrolmentId, 'ENR-2611-095671');
  assert.equal(r.claim.trainees[0].claimAmount, 600);
  assert.equal(r.claim.offsetAmount, 600);
  assert.equal(r.claim.lapseDate, null);
});

test('a typed offset amount is kept', () => {
  const r = normaliseSfecClaim({ ...claim, offsetAmount: '450' });
  assert.ok(r.ok);
  assert.equal(r.claim.offsetAmount, 450);
});

test('a claim needs an SFEC claim ID, a known status and a trainee with an enrolment ID', () => {
  const bad = (patch: object, word: RegExp) => {
    const r = normaliseSfecClaim({ ...claim, ...patch });
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, word);
  };
  bad({ claimId: '' }, /Claim ID/);
  bad({ claimId: '200123456789' }, /not an SFEC Claim ID/);
  bad({ claimStatus: 'Paid' }, /claim status/);
  bad({ trainees: [] }, /at least one trainee/);
  bad({ trainees: [{ traineeName: 'No Id' }] }, /enrolment ID/);
  bad({ trainees: [claim.trainees[0], claim.trainees[0]] }, /twice/);
  bad({ trainees: [{ ...claim.trainees[0], claimAmount: '-5' }] }, /amount/);
  bad({ amountDisbursed: 'abc' }, /Amount disbursed/);
  bad({ lapseDate: '2026-02-30' }, /Lapse date/);
});

test('amounts and dates', () => {
  assert.equal(sfecAmount(''), 0);
  assert.equal(sfecAmount('1,234.567'), 1234.57);
  assert.equal(sfecAmount('x'), null);
  assert.equal(sfecDate(''), null);
  assert.equal(sfecDate('2027-06-05T00:00:00Z'), '2027-06-05');
  assert.equal(sfecDate('05/06/2027'), undefined);
});

test('the overview counts claims per portal status', () => {
  const counts = sfecStatusCounts([{ claimStatus: 'Processed' }, { claimStatus: 'Processed' }, { claimStatus: 'Withdrawn' }]);
  assert.deepEqual(counts, { Processing: 0, Processed: 2, Completed: 0, Withdrawn: 1 });
  assert.deepEqual(Object.keys(counts), [...SFEC_CLAIM_STATUSES]);
});

test('the migration file and the create-on-first-use schema are the same', () => {
  const body = (sql: string) => sql.split('\n').filter((l) => l.trim() && !l.trim().startsWith('--')).map((l) => l.trim()).join('\n');
  const module = read('lib/finance/sfecClaims.ts');
  const start = module.indexOf('SFEC_CLAIM_SCHEMA_SQL = `') + 'SFEC_CLAIM_SCHEMA_SQL = `'.length;
  assert.equal(body(read('database/migrations/sfec_claim.sql')), body(module.slice(start, module.indexOf('`;', start))));
});

test('the page is in the Finance menu and its API needs a staff role', () => {
  const layout = read('layouts/FinanceLayout.tsx');
  assert.match(layout, /case 'sfecClaim'/);
  assert.match(layout, /NavItem target="sfecClaim" label="Enhanced SFEC Claim"/);
  assert.match(read('pages/api/finance/sfec-claims.ts'), /withAuth\(handler, \{ roles: \['admin', 'trainingProvider', 'finance', 'developer'\] \}\)/);
});

// User rule, 2026-12-17: a company now bills like a personal learner, in three invoices: the company's
// net fee, the grant, and the Enhanced SFEC (billed to SWDA, numbered by the claim ID). The SFEC claim ID
// and amount live in the company application's SFC fields.

const trainee = (patch: object = {}) => ({ enrolmentId: 'ENR-2611-095671', traineeName: 'Learner One', traineeNric: '', claimAmount: 600, claimStatus: 'Requested Payout', reason: '', ...patch });

test('the SFEC invoice bills trainees with an amount, not rejected or withdrawn ones', () => {
  const trainees = [trainee(), trainee({ enrolmentId: 'ENR-2611-000002', claimAmount: 150.5 }), trainee({ enrolmentId: 'ENR-2611-000003', claimStatus: 'Rejected' }), trainee({ enrolmentId: 'ENR-2611-000004', claimAmount: 0 })];
  const billable = sfecBillableTrainees({ trainees });
  assert.deepEqual(billable.map((t) => t.enrolmentId), ['ENR-2611-095671', 'ENR-2611-000002']);
  assert.equal(sfecInvoiceTotal(billable), 750.5);
  assert.equal(sfecInvoiceBlocker({ claimId: 'SFEC-2026-0000380', claimStatus: 'Processed', trainees }), null);
  assert.match(String(sfecInvoiceBlocker({ claimId: 'SFEC-2026-0000380', claimStatus: 'Withdrawn', trainees })), /Withdrawn/);
  assert.match(String(sfecInvoiceBlocker({ claimId: 'SFEC-2026-0000380', claimStatus: 'Processed', trainees: [trainee({ claimAmount: 0 })] })), /no trainee/);
});

test('the SFEC line cites the claim ID and each trainee with their enrolment ID; the product name is a tenant setting', () => {
  const fields = sfecLineFields('SFEC-2026-0000380', [trainee()]);
  assert.deepEqual(fields.map((f) => f.value), ['SFEC-2026-0000380', 'Learner One (ENR-2611-095671)']);
  assert.equal(sfecItemName({}), 'Enhanced SFEC Claim');
  assert.equal(sfecItemName({ QBO_SFEC_ITEM_NAME: ' SFEC Offset ' }), 'SFEC Offset');
});

test('the SFEC offset goes on the company invoice as one negative line: added, corrected, or left alone', () => {
  const want = { amount: 600, itemId: '77', itemName: 'Enhanced SFEC Claim', description: 'SFEC line', taxCodeRef: '9' };
  const course = { Id: '1', DetailType: 'SalesItemLineDetail', Amount: 1000, Description: 'Course Name: X', SalesItemLineDetail: { ItemRef: { value: '5' } } };
  const subtotal = { DetailType: 'SubTotalLineDetail', Amount: 1000 };
  const sfec = (amount: number, description = 'SFEC line') => ({ Id: '2', DetailType: 'SalesItemLineDetail', Amount: amount, Description: description, SalesItemLineDetail: { ItemRef: { value: '77' } } });

  const add = planSfecDeduction({ Line: [course, subtotal], TotalAmt: 1090, Balance: 1090 }, want);
  assert.equal(add.action, 'add');
  if (add.action === 'add') {
    assert.equal(add.lines.length, 2);
    assert.equal(add.lines[1].Amount, -600);
    assert.equal(add.lines[1].SalesItemLineDetail.TaxCodeRef.value, '9');
    assert.equal(add.newTotal, 490);
  }

  const fix = planSfecDeduction({ Line: [course, sfec(-500), subtotal], TotalAmt: 590, Balance: 590 }, want);
  assert.equal(fix.action, 'replace');
  if (fix.action === 'replace') { assert.equal(fix.lines[1].Id, '2'); assert.equal(fix.lines[1].Amount, -600); assert.equal(fix.newTotal, 490); }

  assert.equal(planSfecDeduction({ Line: [course, sfec(-600)], TotalAmt: 490, Balance: 490 }, want).action, 'none');
});

test('a company invoice with a payment on it, or smaller than the offset, is never changed', () => {
  const want = { amount: 600, itemId: '77', itemName: 'Enhanced SFEC Claim', description: 'SFEC line', taxCodeRef: '9' };
  const course = { DetailType: 'SalesItemLineDetail', Amount: 1000, SalesItemLineDetail: { ItemRef: { value: '5' } } };
  const paid = planSfecDeduction({ Line: [course], TotalAmt: 1090, Balance: 0 }, want);
  assert.equal(paid.action, 'skip');
  if (paid.action === 'skip') assert.match(paid.reason, /payment/);
  const small = planSfecDeduction({ Line: [course], TotalAmt: 500, Balance: 500 }, want);
  assert.equal(small.action, 'skip');
});

test('the company pipeline makes the SFEC invoice after the grant invoices, and the claim fills the SFC fields', () => {
  const pipeline = read('lib/quickbooks/createCompanyApplicationInvoice.ts');
  assert.match(pipeline, /await processSfecInvoicesForGroup\(rows\);/);
  const store = read('lib/finance/sfecClaims.ts');
  assert.match(store, /SET skillsfuture_credit = \$1, skillsfuture_credit_claim_id = \$2/);
  const builder = read('lib/quickbooks/createCompanyApplicationSfecInvoice.ts');
  assert.match(builder, /DocNumber: docNumber/);
  assert.doesNotMatch(builder, /qboSendInvoice/);
  assert.match(read('pages/api/finance/sfec-claims.ts'), /dryRun: req\.body\.dryRun !== false/);
});

test('SFEC cannot pay the GST: an offset above the fee before GST is refused', () => {
  const want = { amount: 600, itemId: '77', itemName: 'Enhanced SFEC Claim', description: 'SFEC line', taxCodeRef: '9' };
  const course = { DetailType: 'SalesItemLineDetail', Amount: 600, SalesItemLineDetail: { ItemRef: { value: '5' } } };
  // Fee 600 + GST 54 = 654: an offset of 600 leaves exactly the GST, which the company pays.
  const exact = planSfecDeduction({ Line: [course], TotalAmt: 654, Balance: 654, TxnTaxDetail: { TotalTax: 54 } }, want);
  assert.equal(exact.action, 'add');
  if (exact.action === 'add') assert.equal(exact.newTotal, 54);
  // Fee 580 + GST 54 = 634: an offset of 600 would eat into the GST.
  const over = planSfecDeduction({ Line: [course], TotalAmt: 634, Balance: 634, TxnTaxDetail: { TotalTax: 54 } }, want);
  assert.equal(over.action, 'skip');
  if (over.action === 'skip') assert.match(over.reason, /SFEC cannot pay the GST/);
});

test('the SFEC invoice goes to the Finance team and the net-fee invoice to the company, as templates', () => {
  assert.equal(EMAIL_TEAM_TO_FALLBACK.ca_sfec_invoice_finance, 'finance');
  assert.deepEqual(EMAIL_TEAM_CC.ca_sfec_invoice_company, ['finance', 'operations']);
  assert.deepEqual(EMAIL_TEAM_CC.ca_invoice_company, ['finance', 'operations']);
  assert.ok(ORDER_EMAIL_STAFF_KEYS.includes('ca_sfec_invoice_finance'));
  assert.ok(!ORDER_EMAIL_STAFF_KEYS.includes('ca_sfec_invoice_company'));
  for (const key of ['ca_sfec_invoice_company', 'ca_sfec_invoice_finance'] as const) {
    const template = DEFAULT_ORDER_EMAIL_TEMPLATES[key];
    assert.ok(template.body.includes(`{${ORDER_EMAIL_REQUIRED_VARIABLE[key]!.name}}`), key);
    const vars = Object.fromEntries(ORDER_EMAIL_VARIABLES[key].map((v) => [v, 'x']));
    const mail = renderOrderEmail(template, vars);
    assert.doesNotMatch(mail.subject + mail.html, /\{[A-Z_]+\}/, `${key} uses a variable it does not list`);
  }
  assert.match(DEFAULT_ORDER_EMAIL_TEMPLATES.ca_sfec_invoice_company.body, /SFEC cannot be used to pay GST/);
  // The company is told only when its invoice really carries the offset.
  assert.equal(companyInvoiceCarriesOffset('added'), true);
  assert.equal(companyInvoiceCarriesOffset('skipped'), false);
  assert.equal(companyInvoiceCarriesOffset('not_found'), false);
  const sender = read('lib/finance/sfecInvoiceEmail.ts');
  assert.match(sender, /ca_auto_send_invoice_email/);
  assert.match(sender, /claimSend\(claim\.claimId, 'company_emailed_at'\)/);
});
