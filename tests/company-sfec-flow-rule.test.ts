/**
 * Website Registration - Company (user flow, 2026-12-19; Enhanced SFEC a payment option since 2026-12-20): the
 * storefront sends the funding option and the payment option (Enhanced SFEC is one) with the order; the form and documents go to Finance and Operations at submit; the learners are
 * enrolled; the enrolment data follows after the grants; an SFEC company gets the guide with a QR code
 * to the Enhanced SFEC Claim form; the invoice (less the SFEC) goes to the company Cc Finance and
 * Operations; only then the class, the trainer subflow and the storefront's Enrolled status.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  enhancedSfecOf, COMPANY_ORDER_STEPS, daysBetween, normaliseIncomingOrder, fundingOptionOf, paymentMethodLabel,
  checkoutChoiceRows, enhancedSfecChoiceLabel,
} from '../lib/orderIntake/orderIntakeRule';
import {
  validateSfecClaimForm, sfecClaimFormLink, sfecClaimQrUrl, sfecScreenshotAllowed, SFEC_MAX_AMOUNT_PER_LEARNER,
} from '../lib/finance/sfecClaimFormRule';
import { sfecApplyStepsHtml } from '../lib/finance/sfecApplyGuideRule';

const read = (f: string) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');

test('the storefront\'s Enhanced SFEC tick is read leniently and stays unknown when not sent', () => {
  for (const v of [true, 1, 'yes', 'Yes', 'true', '1', 'y']) assert.equal(enhancedSfecOf(v), true, String(v));
  for (const v of [false, 0, 'no', 'false', '0', 'N']) assert.equal(enhancedSfecOf(v), false, String(v));
  for (const v of [undefined, null, '', 'maybe']) assert.equal(enhancedSfecOf(v), null, String(v));
});

const order = (facts: Record<string, unknown>) =>
  normaliseIncomingOrder({ orderItemId: 9, courseCode: 'TGS-2024012345', sponsorship: 'Employer-Sponsored', facts })!;

test('Enhanced SFEC is a payment option: paymentMethod sfec means yes (ai-mms checkout, 2026-12-20)', () => {
  const sfec = order({ paymentMethod: 'sfec', fundingOption: 'cheque', enhancedSfec: true });
  assert.equal(sfec.enhancedSfec, true);
  assert.equal(sfec.paymentMethod, 'sfec');
  assert.equal(sfec.fundingOption, 'wsq');
  // The payment option alone is enough, even without the old flag.
  assert.equal(order({ paymentMethod: 'SFEC' }).enhancedSfec, true);
  // Another payment option: no SFEC.
  const invoice = order({ paymentMethod: 'invoicing', fundingOption: 'citrep', enhancedSfec: false });
  assert.equal(invoice.enhancedSfec, false);
  assert.equal(invoice.fundingOption, 'ibf');
  // A mixed cart keeps the checkbox and pays with the funding itself.
  const mixed = order({ paymentMethod: 'cheque', enhancedSfec: true, fundingOption: null });
  assert.equal(mixed.enhancedSfec, true);
  assert.equal(mixed.fundingOption, 'wsq');
  // Nothing sent: unknown.
  const none = order({});
  assert.equal(none.enhancedSfec, null);
  assert.equal(none.fundingOption, null);
  assert.equal(none.paymentMethod, null);
});

test('funding and payment options read and label as the checkout shows them', () => {
  assert.equal(fundingOptionOf('cheque'), 'wsq');
  assert.equal(fundingOptionOf('citrep'), 'ibf');
  assert.equal(fundingOptionOf('hitpay'), null);
  assert.equal(paymentMethodLabel('purchaseorder'), 'e-Invoice');
  assert.equal(paymentMethodLabel('cash'), 'PayNow');
  assert.equal(paymentMethodLabel('sfec'), 'Enhanced SFEC');
  assert.equal(paymentMethodLabel('newmethod'), 'newmethod');
  assert.equal(paymentMethodLabel(null), '');
  assert.deepEqual(checkoutChoiceRows({ funding_option: 'wsq', payment_method: 'sfec' }),
    [['Funding option (checkout)', 'WSQ/CASL Funding'], ['Payment option (checkout)', 'Enhanced SFEC']]);
  assert.equal(enhancedSfecChoiceLabel({ enhanced_sfec: true, payment_method: 'sfec' }), 'Chosen as the payment option at checkout');
  assert.equal(enhancedSfecChoiceLabel({ enhanced_sfec: false, payment_method: 'invoicing' }), 'Not chosen at checkout');
  assert.equal(enhancedSfecChoiceLabel({ enhanced_sfec: null }), 'Not given');
});

test('the order keeps its funding and payment options; the chart asks about the payment option, WSQ first', () => {
  const flow = read('lib/orderIntake/orderIntake.ts');
  assert.match(flow, /order\.fundingOption, order\.paymentMethod/);
  assert.match(read('lib/orderIntake/orderIntakeSchema.ts'), /ADD COLUMN IF NOT EXISTS payment_method TEXT/);
  assert.match(read('database/migrations/order_intake.sql'), /ADD COLUMN IF NOT EXISTS funding_option TEXT/);
  const chart = read('components/training-provider/OrderEnrolmentFlowChart.tsx');
  assert.match(chart, /title: 'Enhanced SFEC payment option\?'/);
  assert.doesNotMatch(chart, /SFEC (option )?ticked|IBF course\?/);
  assert.equal((chart.match(/title: 'WSQ course\?'/g) || []).length, 2);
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
  assert.ok(at('c-enrol') < at('c-ok') && at('c-ok') < at('c-class') && at('c-class') < chart.indexOf("...trainerSteps('c', 'c-sfec')")
    && chart.indexOf("...trainerSteps('c', 'c-sfec')") < at('c-sfec') && at('c-sfec') < at('c-inv') && at('c-inv') < at('c-invmail'));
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
  assert.match(read('lib/orderIntake/storefrontEnrolled.ts'),
    /CASE WHEN oi\.form_kind = 'company'\s+THEN oi\.calendar_result IS NOT NULL AND \$\{companyOrderOnAdminCalendarSql\(\)\}/);
});

test('every Yes/No side answer that carries on names the box it returns to (2026-12-20)', () => {
  const chart = fs.readFileSync(path.join(__dirname, '..', 'components/training-provider/OrderEnrolmentFlowChart.tsx'), 'utf8');
  assert.match(chart, /Then on to/);
  assert.match(chart, /Also reached from/);
  // The trainer decision's Yes skips the Trainer Assignment Subflow and goes on to billing / the SFEC check.
  assert.match(chart, /\.\.\.trainerSteps\('s', 's-inv'\)/);
  assert.match(chart, /\.\.\.trainerSteps\('c', 'c-sfec'\)/);
  for (const [from, to] of [["'s-complete'", "'s-enrol'"], ["'s-sfc'", "'s-submit'"], ["'f-ok'", "'f-fin'"]]) {
    const at = chart.indexOf(`id: ${from}`);
    assert.ok(at > 0 && chart.slice(at, at + 400).includes(`rejoinAt: ${to}`), `${from} rejoins at ${to}`);
  }
});
