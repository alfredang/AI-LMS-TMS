/**
 * Website Registration - Company (user flow, 2026-12-19): the storefront sends the Enhanced SFEC tick
 * with the order; the form and documents go to Finance and Operations at submit; the learners are
 * enrolled; the enrolment data follows after the grants; an SFEC company gets the guide with a QR code
 * to the Enhanced SFEC Claim form; the invoice (less the SFEC) goes to the company Cc Finance and
 * Operations; only then the class, the trainer subflow and the storefront's Enrolled status.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  enhancedSfecOf, COMPANY_ORDER_STEPS, daysBetween, normaliseIncomingOrder,
} from '../lib/orderIntake/orderIntakeRule';
import {
  validateSfecClaimForm, sfecClaimFormLink, sfecClaimQrUrl, sfecScreenshotAllowed, SFEC_MAX_AMOUNT_PER_LEARNER,
} from '../lib/finance/sfecClaimFormRule';
import { sfecApplyStepsHtml } from '../lib/finance/sfecApplyGuideRule';

const read = (f: string) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the storefront\'s Enhanced SFEC tick is read leniently and stays unknown when not sent', () => {
  for (const v of [true, 1, 'yes', 'Yes', 'true', '1', 'y']) assert.equal(enhancedSfecOf(v), true, String(v));
  for (const v of [false, 0, 'no', 'false', '0', 'N']) assert.equal(enhancedSfecOf(v), false, String(v));
  for (const v of [undefined, null, '', 'maybe']) assert.equal(enhancedSfecOf(v), null, String(v));
});

test('the order keeps the tick it came with (facts.enhancedSfec)', () => {
  if (typeof normaliseIncomingOrder !== 'function') return;
  const src = read('lib/orderIntake/orderIntakeRule.ts');
  assert.match(src, /enhancedSfecOf\(facts\.enhancedSfec \?\? raw\.enhancedSfec\)/);
});

test('the class comes right after the enrolment result, before the Enhanced SFEC check and the invoice', () => {
  assert.deepEqual([...COMPANY_ORDER_STEPS], ['enrolment', 'result_to_staff', 'class', 'trainer', 'sfec_check', 'invoice', 'invoice_email']);
  const rule = read('lib/orderIntake/orderIntakeRule.ts');
  const flow = read('lib/orderIntake/orderIntake.ts');
  // Nothing about the invoice or the SFEC claim holds the class any more.
  assert.doesNotMatch(rule + flow, /companyClassWait|SFEC_CLAIM_CLASS_RELEASE_DAYS/);
  const company = flow.slice(flow.indexOf("if (row.form_kind === 'company') {\n    const learners"), flow.indexOf('const requests = (await pool.query('));
  const reported = company.indexOf('await reportEnrolmentResult(');
  const cls = company.indexOf('await setUpCompanyLearners(row, report, dryRun)');
  const guide = company.indexOf('await sendCompanySfecGuide(');
  assert.ok(reported > 0 && reported < cls && cls < guide, 'result email → class → Enhanced SFEC guide');
  // The chart draws the same order.
  const chart = read('components/training-provider/OrderEnrolmentFlowChart.tsx');
  const at = (id: string) => chart.indexOf(`{ id: '${id}'`);
  assert.ok(at('c-enrol') < at('c-ok') && at('c-ok') < at('c-class') && at('c-class') < chart.indexOf("...trainerSteps('c')")
    && chart.indexOf("...trainerSteps('c')") < at('c-sfec') && at('c-sfec') < at('c-inv') && at('c-inv') < at('c-invmail'));
  // The pipeline: result and class before the invoice sweep.
  const bulk = read('lib/autoEnrolCompanyApplications.ts');
  assert.ok(bulk.indexOf("await runOrderFlowFor(uniqueIds, 'order enrolment result')") < bulk.indexOf('generateInvoicesForApplications(uniqueIds)'));
});

test('daysBetween counts whole days, null when a date is missing', () => {
  assert.equal(daysBetween('2026-12-19', '2026-12-22'), 3);
  assert.equal(daysBetween('2026-12-19', '2026-12-19T09:30:00+08:00'), 0);
  assert.equal(daysBetween('2026-12-19', '2026-12-18'), -1);
  assert.equal(daysBetween('2026-12-19', null), null);
});

test('the Enhanced SFEC Claim form checks the claim ID and the amounts of the order\'s learners', () => {
  const learners = [
    { enrolmentId: 'ENR-1', name: 'Tan Ah Kow', nric: 'S****567A' },
    { enrolmentId: 'ENR-2', name: 'Lim Mei', nric: 'S****123B' },
  ];
  const ok = validateSfecClaimForm({ claimId: ' sfec-2026-0000380 ', trainees: [{ enrolmentId: 'enr-1', amount: '500' }, { enrolmentId: 'ENR-2', amount: '' }] }, learners);
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.claimId, 'SFEC-2026-0000380');
    assert.equal(ok.trainees.length, 1);
    assert.equal(ok.total, 500);
  }
  assert.equal(validateSfecClaimForm({ claimId: 'SFC-123', trainees: [] }, learners).ok, false);
  assert.equal(validateSfecClaimForm({ claimId: 'SFEC-2026-0000380', trainees: [] }, learners).ok, false, 'no amount');
  assert.equal(validateSfecClaimForm({ claimId: 'SFEC-2026-0000380', trainees: [{ enrolmentId: 'ENR-9', amount: 100 }] }, learners).ok, false, 'not on the order');
  assert.equal(validateSfecClaimForm({ claimId: 'SFEC-2026-0000380', trainees: [{ enrolmentId: 'ENR-1', amount: SFEC_MAX_AMOUNT_PER_LEARNER + 1 }] }, learners).ok, false);
  assert.equal(validateSfecClaimForm({ claimId: 'SFEC-2026-0000380', trainees: [{ enrolmentId: 'ENR-1', amount: 100 }] }, []).ok, false, 'nobody enrolled yet');
});

test('the claim form link, its QR code and the photo types', () => {
  assert.equal(sfecClaimFormLink('https://lms.example/', 'a b'), 'https://lms.example/sfec-claim/a%20b');
  assert.equal(sfecClaimQrUrl('https://lms.example', 'tok'), 'https://lms.example/api/public/order-form-qr?t=tok&k=sfec');
  assert.ok(sfecScreenshotAllowed('image/jpeg', 'x.jpg'));
  assert.ok(sfecScreenshotAllowed('', 'claim.HEIC'));
  assert.ok(sfecScreenshotAllowed('application/pdf', 'x'));
  assert.ok(!sfecScreenshotAllowed('application/zip', 'x.zip'));
});

test('the how-to-claim email carries the QR code and the link to the claim form', () => {
  const html = sfecApplyStepsHtml('Acme', { link: 'https://lms.example/sfec-claim/tok', qrUrl: 'https://lms.example/qr' });
  assert.ok(html.includes('https://lms.example/sfec-claim/tok'));
  assert.ok(html.includes('src="https://lms.example/qr"'));
  assert.ok(!sfecApplyStepsHtml('Acme').includes('sfec-claim'), 'no form without a link');
});

test('the claim form is public by token, the camera is optional, and the claim reaches Finance', () => {
  const api = read('pages/api/public/sfec-claim.ts');
  assert.match(api, /limited\(`sfec-claim:ip:/);
  const page = read('pages/sfec-claim/[token].tsx');
  assert.match(page, /capture="environment"/);
  assert.match(page, /accept="image\/\*,application\/pdf"/);
  const store = read('lib/orderIntake/sfecClaimSubmission.ts');
  assert.ok(store.indexOf('saveSfecClaim(') < store.indexOf('sendSfecClaimStaffEmail('), 'recorded, then emailed');
  assert.match(store, /createSfecClaimInvoice\(/);
  assert.match(store, /processOrderIntake\(/);
});

test('the company invoice is Cc\'d to Finance and Operations; Enrolled reaches the storefront only after the class', () => {
  assert.match(read('lib/quickbooks/sendCompanyApplicationInvoiceEmails.ts'), /ccWithTeams\('ca_invoice_company'/);
  assert.match(read('lib/orderIntake/storefrontEnrolled.ts'), /oi\.form_kind IS DISTINCT FROM 'company' OR oi\.calendar_result IS NOT NULL/);
});
