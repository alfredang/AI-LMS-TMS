import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SFC_REMARK, ageOn, claimCheck, claimIdFormatValid, cleanClaimId, fundingLevel, gstRate, mySkillsFutureCourseUrl,
  proformaAmounts, proformaNumber, proformaEstimateBody, proformaGrantItemName, PROFORMA_VALID_DAYS,
} from '../lib/proforma/proformaRule';
import { existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { enrolmentFormName } from '../lib/forms/ibfFormRule';
import { validateEnrolmentDetails } from '../lib/learner/enrolmentDetailRules';

// User rule, 2026-12-18: the SWDA and IBF Personal Forms ask whether the learner uses SkillsFuture Credit (default No).
// Yes runs the Proforma Invoice Subflow (a proforma PDF to download, a copy on Billing History, the MySkillsFuture
// link), then the Claim ID is checked with SSG before the Submit page. No goes straight to the Submit page.
const read = (f: string) => readFileSync(f, 'utf8');

test('the forms are named SWDA Personal Form and IBF Personal Form', () => {
  assert.equal(enrolmentFormName('personal', false), 'SWDA Personal Form');
  assert.equal(enrolmentFormName('personal', true), 'IBF Personal Form');
});

test('the SkillsFuture Credit note names the balance and the $4,000 top-up', () => {
  assert.match(SFC_REMARK, /balance/);
  assert.match(SFC_REMARK, /\$4,000/);
});

test('funding level: foreigner none, Singapore Citizen 40+ MCES, otherwise baseline', () => {
  assert.equal(fundingLevel({ nric: 'G1234567X', nationality: 'Singapore Citizen' }), 'none');
  assert.equal(fundingLevel({ nric: 'S1234567D', nationality: 'Foreigner' }), 'none');
  assert.equal(fundingLevel({ nric: 'S7012345A', nationality: 'Singapore Citizen', dateOfBirth: '1970-05-01', courseStart: '2027-01-10' }), 'mces');
  assert.equal(fundingLevel({ nric: 'S7012345A', nationality: 'Singapore Citizen', dateOfBirth: '1987-01-11', courseStart: '2027-01-10' }), 'baseline');
  assert.equal(fundingLevel({ nric: 'S7012345A', nationality: 'Singapore PR', dateOfBirth: '1970-05-01', courseStart: '2027-01-10' }), 'baseline');
  assert.equal(ageOn('1987-01-10', '2027-01-10'), 40);
  assert.equal(ageOn('1987-01-11', '2027-01-10'), 39);
});

test('GST: a fraction or a percentage; a zero course rate falls back to the tenant rate', () => {
  assert.equal(gstRate(9), 0.09);
  assert.equal(gstRate(0.09), 0.09);
  assert.equal(gstRate(null, undefined), 0.09);
  const a = proformaAmounts({ feeExGst: 1000, taxPercent: 0, tenantGstRate: 9, level: 'none' });
  assert.equal(a.gst, 90);
  const b = proformaAmounts({ feeExGst: 1000, taxPercent: null, tenantGstRate: 0, level: 'none' });
  assert.equal(b.gst, 0);
});

test('fee less the grant from the course net fees, plus GST', () => {
  // Course fee 1000, GST 9%: after baseline funding 590 (500 + 90), after MCES 390 (300 + 90).
  const base = proformaAmounts({ feeExGst: 1000, taxPercent: 0.09, afterNormal: 590, afterMces: 390, level: 'baseline' });
  assert.deepEqual([base.fee, base.grant, base.gst, base.netFee], [1000, 500, 90, 590]);
  const mces = proformaAmounts({ feeExGst: 1000, taxPercent: 0.09, afterNormal: 590, afterMces: 390, level: 'mces' });
  assert.deepEqual([mces.grant, mces.netFee], [700, 390]);
  assert.match(String(mces.grantLabel), /Mid-Career/);
  assert.equal(base.grantLabel, 'Less: WSQ Subsidy (Baseline)');
  const foreigner = proformaAmounts({ feeExGst: 1000, taxPercent: 0.09, afterNormal: 590, level: 'none' });
  assert.deepEqual([foreigner.grant, foreigner.netFee, foreigner.grantLabel], [0, 1090, null]);
  assert.equal(foreigner.lines.length, 2);
});

test('no course net fee: 50% baseline, 70% MCES; a grant on record wins', () => {
  assert.equal(proformaAmounts({ feeExGst: 1000, taxPercent: 9, level: 'baseline' }).grant, 500);
  assert.equal(proformaAmounts({ feeExGst: 1000, taxPercent: 9, level: 'mces' }).grant, 700);
  const known = proformaAmounts({ feeExGst: 1000, taxPercent: 9, afterNormal: 590, level: 'baseline', knownGrant: 450, knownGrantLabel: 'SSG grant' });
  assert.deepEqual([known.grant, known.netFee, known.grantLabel], [450, 640, 'Less: SSG grant']);
  assert.equal(proformaAmounts({ feeExGst: 100, taxPercent: 9, level: 'baseline', knownGrant: 500 }).grant, 100);
  assert.match(String(proformaAmounts({ feeExGst: 1000, level: 'baseline', ibf: true }).grantLabel), /IBF-STS/);
});

test('proforma number: PF-<yymmdd SGT>-<6 characters of the id>', () => {
  assert.equal(proformaNumber('3f2a9c1e-0000-4000-8000-000000000000', new Date('2026-12-17T17:30:00Z')), 'PF-261218-3F2A9C');
});

test('Claim ID: tidy, format, and the SSG check', () => {
  assert.equal(cleanClaimId(' abc-12345 '), 'ABC-12345');
  assert.equal(claimIdFormatValid('2026-1234567'), true);
  assert.equal(claimIdFormatValid('12'), false);
  assert.equal(claimIdFormatValid('abc 123 <x>'), false);

  assert.equal(claimCheck({ kind: 'not_found' }, { courseCode: 'TGS-1' }).ok, false);
  const dead = claimCheck({ kind: 'found', status: 'Cancelled', amount: 500, courseCode: 'TGS-1' }, { courseCode: 'TGS-1' });
  assert.equal(dead.ok, false);
  const other = claimCheck({ kind: 'found', status: 'Pending', amount: 500, courseCode: 'TGS-2' }, { courseCode: 'TGS-1' });
  assert.equal(other.ok, false);
  assert.deepEqual(claimCheck({ kind: 'found', status: 'Pending', amount: 500, courseCode: 'tgs-1' }, { courseCode: 'TGS-1' }),
    { ok: true, verified: true, status: 'Pending', amount: 500 });
  // SSG down: the learner is not blocked, the Claim ID is kept unverified for Finance.
  assert.deepEqual(claimCheck({ kind: 'unavailable', reason: 'timeout' }, { courseCode: 'TGS-1' }), { ok: true, verified: false, reason: 'timeout' });
});

test('MySkillsFuture link goes to the course', () => {
  assert.match(mySkillsFutureCourseUrl('TGS-2024012345'), /courseReferenceNumber=TGS-2024012345$/);
  assert.match(mySkillsFutureCourseUrl(null), /skillsfuture-credit/);
});

test('SkillsFuture Credit defaults to No and Yes needs no amount on the details step', () => {
  const base = {
    traineeName: 'Tan Ah Kow', nric: 'S1234567D', dateOfBirth: '1990-02-01', nationality: 'Singapore Citizen',
    contactNumber: '91234567', email: 'a@b.sg', sponsorshipType: 'Individual',
  };
  const none = validateEnrolmentDetails({ ...base });
  assert.ok(none.ok, JSON.stringify(none));
  if (none.ok) assert.equal(none.data.usesSfc, false);
  const yes = validateEnrolmentDetails({ ...base, usesSfc: 'yes' });
  assert.ok(yes.ok, JSON.stringify(yes));
  if (yes.ok) assert.equal(yes.data.usesSfc, true);
});

test('the form API makes the proforma, checks the Claim ID with SSG, and refuses a submit without the checked Claim ID', () => {
  const api = read('pages/api/public/enrolment-request.ts');
  assert.match(api, /action === 'proforma'/);
  assert.match(api, /action === 'claim'/);
  assert.match(api, /lookupSfcClaim\(/);
  assert.match(api, /formProforma\.sfc_claim_id !== claimId/);
  const page = read('pages/enrol/[runId].tsx');
  assert.match(page, /Submit Successful/);
  assert.match(page, /type Step = 'details' \| 'sfc' \| 'submit'/);
  assert.match(read('pages/ibf-enrol/[runId].tsx'), /from '..\/enrol\/\[runId\]'/);
});

test('Billing History lists the learner\'s proformas, and a learner reads only their own', () => {
  const api = read('pages/api/billing/billing-history.ts');
  assert.match(api, /proformasForUser\(userId\)/);
  assert.match(api, /staff && typeof req\.query\.userId === 'string'/);
  assert.match(api, /'learner'\]/);
});

// User rules, 2026-12-18: the proforma is a QuickBooks Estimate in the invoice's format (course fee, less the WSQ
// subsidy, add GST, net fee to pay), everything the invoice has but the SkillsFuture Credit line, downloaded as
// QuickBooks' PDF; no PDF drawn in the TMS; the workflow is Active with no job.
test('the Estimate: course fee with GST, less the WSQ subsidy Out of Scope, no SkillsFuture Credit line', () => {
  const amounts = proformaAmounts({ feeExGst: 1000, taxPercent: 0.09, afterNormal: 590, level: 'baseline' });
  const body = proformaEstimateBody({
    number: 'PF-261218-3F2A9C', txnDate: '2026-12-18', expiryDate: '2027-01-12', customerId: '58',
    learner: { name: 'Tan Ah Kow', email: 'tan@example.com' },
    course: { itemId: '101', itemName: 'WSQ - Course', lineText: 'Course Name: WSQ - Course (TGS-1)\nParticipant Name: Tan Ah Kow' },
    grant: { itemId: '202', itemName: 'WSQ Funding (Baseline)', lineText: 'Less: WSQ Funding (Baseline)' },
    taxGst: 'GST9', taxOos: 'OOS', amounts, memo: 'note', privateNote: 'TMS proforma',
  });
  assert.equal(body.DocNumber, 'PF-261218-3F2A9C');
  assert.equal(body.GlobalTaxCalculation, 'TaxExcluded');
  assert.equal(body.BillAddr.Line1, 'Tan Ah Kow');
  assert.equal(body.Line.length, 2);
  const [course, grant] = body.Line;
  assert.deepEqual([course.Amount, course.SalesItemLineDetail.TaxCodeRef.value, course.SalesItemLineDetail.ItemRef.value], [1000, 'GST9', '101']);
  assert.deepEqual([grant.Amount, grant.SalesItemLineDetail.TaxCodeRef.value, grant.Description], [-500, 'OOS', 'Less: WSQ Funding (Baseline)']);
  assert.ok(!JSON.stringify(body).includes('SkillsFuture Claim'));
  const foreigner = proformaEstimateBody({
    number: 'PF-1', txnDate: '2026-12-18', expiryDate: '2027-01-12', customerId: '58', learner: { name: 'A', email: null },
    course: { itemId: '101', lineText: 'x' }, grant: null, taxGst: 'GST9', taxOos: 'OOS', memo: '', privateNote: '',
    amounts: proformaAmounts({ feeExGst: 1000, taxPercent: 0.09, level: 'none' }),
  });
  assert.equal(foreigner.Line.length, 1);
  assert.equal(foreigner.BillEmail, undefined);
  assert.equal(PROFORMA_VALID_DAYS, 25);
});

test('the subsidy line goes on the course\'s funding product', () => {
  assert.equal(proformaGrantItemName('baseline', 'WSQ'), 'WSQ Funding (Baseline)');
  assert.equal(proformaGrantItemName('mces', 'WSQ'), 'WSQ Funding (MCES)');
  assert.equal(proformaGrantItemName('mces', 'CASL'), 'CASL Funding (MCES/SME)');
  assert.equal(proformaGrantItemName('baseline', 'WSQ', 'Mid-Career Enhanced Subsidy'), 'WSQ Funding (MCES)');
});

test('the proforma comes from QuickBooks only: no PDF drawn in the TMS, and the form says try again', () => {
  assert.equal(existsSync('lib/proforma/proformaPdf.ts'), false);
  const store = read('lib/proforma/proformaStore.ts');
  assert.match(store, /upsertProformaEstimate\(/);
  assert.doesNotMatch(store, /pdf-lib|buildProformaPdf/);
  assert.match(read('lib/proforma/proformaEstimate.ts'), /qboFetchEstimatePdf\(/);
  assert.match(read('pages/api/public/enrolment-request.ts'), /status\(503\)/);
  assert.match(read('lib/orderIntake/orderIntake.ts'), /Proforma invoice \(QuickBooks Estimate\)/);
});

// User rules, 2026-12-18: the proforma is only for the SkillsFuture Credit claim, so the Personal Form is its
// trigger: no 4 AM sweep, no enrolment proforma, no Finance Generate; the QuickBooks Estimate function works out the fee.
// 2026-12-20: a website order that skips the form with SkillsFuture Credit = Yes is the one other trigger.
test('the Personal Form and a skipped form\'s order are the only proforma triggers; the 4 AM sweep is gone', () => {
  for (const gone of [
    'pages/api/external/auto-generate-proforma-invoices.ts', 'pages/api/admin/run-auto-generate-proforma-invoices.ts',
    'pages/api/finance/invoice/generate-proforma.ts', 'pages/api/billing/proforma.ts', 'lib/services/proformaInvoiceService.ts',
  ]) assert.equal(existsSync(gone), false, gone);
  assert.doesNotMatch(read('lib/scheduler/scheduler.ts'), /auto_generate_proforma_invoices/);
  assert.doesNotMatch(read('pages/api/admin/assign-student.ts'), /Proforma(Generation|ForEnrollment)/);
  assert.doesNotMatch(read('pages/api/external/auto-create-learners.ts'), /Proforma(Generation|ForEnrollment)/);
  assert.doesNotMatch(read('components/finance/ProFormaInvoiceView.tsx'), /generate-proforma|api\/billing\/proforma/);
  // The third is the website's SWDA Personal Form, sent to the TMS (user request, 2026-12-21): the same form, on the storefront.
  const callers = ['pages/api/public/enrolment-request.ts', 'lib/orderIntake/orderSfcProforma.ts', 'lib/orderIntake/swdaFormSubmission.ts'];
  for (const c of callers) assert.match(read(c), /createProforma\(/);
  // Nobody else makes one.
  const others = execSync("grep -rl 'createProforma(' lib pages components --include=*.ts --include=*.tsx", { encoding: 'utf8' })
    .split('\n').filter(Boolean).filter((f) => !callers.includes(f) && f !== 'lib/proforma/proformaStore.ts');
  assert.deepEqual(others, []);
  assert.match(read('lib/proforma/proformaEstimate.ts'), /proformaAmounts\(/);
});
