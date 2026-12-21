/**
 * The workflow changes of 2026-12-17, as the code must run them:
 *   - SWDA and IBF forms on their own routes; documents to WSQ or IBF Supporting Document;
 *   - the class is settled in the TMS only after an enrolment and its result email to Finance and Operations;
 *   - every Direct Application enrolment result goes to Finance, once per result;
 *   - Enhanced SFEC: the company's answer, the how-to-claim steps, the invoice email held for the claim.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { formRoute, formRouteRedirect } from '../lib/forms/ibfFormRule';
import { companyInvoiceReviewReason, orderFormLink, settleClassNow, supportingDocsFolderNameFor, validateCompanySubmission } from '../lib/orderIntake/orderIntakeRule';
import { orderEscalationKindOf } from '../lib/orderIntake/orderEscalationRule';
import { holdInvoiceForSfec, parsePlansSfec, sfecApplySteps, sfecApplyStepsHtml } from '../lib/finance/sfecApplyGuideRule';
import { daEnrolmentOutcome, daEnrolmentResultIsNew, daEnrolmentResultKey } from '../lib/directApplicationEnrolmentResultRule';

test('SWDA and IBF forms have their own routes', () => {
  assert.equal(formRoute('personal', false), '/enrol');
  assert.equal(formRoute('personal', true), '/ibf-enrol');
  assert.equal(formRoute('company', false), '/company-enrol');
  assert.equal(formRoute('company', true), '/ibf-company-enrol');
  assert.equal(orderFormLink('https://lms.example/', 'tok', 'personal', 'run-1', true), 'https://lms.example/ibf-enrol/run-1?order=tok');
  assert.equal(orderFormLink('https://lms.example', 'tok', 'company', null, false), 'https://lms.example/company-enrol/tok');
  assert.equal(orderFormLink('https://lms.example', 'tok', 'company', null, true), 'https://lms.example/ibf-company-enrol/tok');
  // An old link opens the right form for the class's course type; the right page stays put.
  assert.equal(formRouteRedirect('/enrol/run-1', 'personal', true), '/ibf-enrol/run-1');
  assert.equal(formRouteRedirect('/ibf-enrol/run-1', 'personal', false), '/enrol/run-1');
  assert.equal(formRouteRedirect('/company-enrol/tok', 'company', false), null);
  assert.equal(formRouteRedirect('/ibf-company-enrol/tok', 'company', true), null);
});

test('supporting documents go to WSQ or IBF Supporting Document', () => {
  assert.equal(supportingDocsFolderNameFor(false), 'WSQ Supporting Document');
  assert.equal(supportingDocsFolderNameFor(true), 'IBF Supporting Document');
});

test('the class is settled in the TMS only after the enrolment and its result email to Finance and Operations', () => {
  assert.equal(settleClassNow({ calendarOnly: false, enrolledLearners: 0, resultReported: false }), false);
  assert.equal(settleClassNow({ calendarOnly: false, enrolledLearners: 0, resultReported: true }), false);
  assert.equal(settleClassNow({ calendarOnly: false, enrolledLearners: 1, resultReported: false }), false);
  assert.equal(settleClassNow({ calendarOnly: false, enrolledLearners: 1, resultReported: true }), true);
  assert.equal(settleClassNow({ calendarOnly: true, enrolledLearners: 0, resultReported: false }), true);
});

test('a Direct Application enrolment result is reported once per result', () => {
  assert.equal(daEnrolmentOutcome({ skipped: true, enrolmentId: 'ENR-1' }), null);
  assert.equal(daEnrolmentOutcome({ failedStep: 'grant' }), null);
  const enrolled = daEnrolmentOutcome({ enrolmentId: 'enr-1' })!;
  assert.deepEqual(enrolled, { kind: 'enrolled', enrolmentId: 'enr-1' });
  const refused = daEnrolmentOutcome({ failedStep: 'enrolment', error: 'Course run closed' })!;
  assert.equal(refused.kind, 'refused');
  assert.equal(daEnrolmentResultKey('a1', enrolled), 'da_enrolment_result:a1:enrolled:ENR-1');
  // New only when this run changed it: enrolled now, or a refusal not seen before.
  assert.equal(daEnrolmentResultIsNew(null, {}, enrolled), true);
  assert.equal(daEnrolmentResultIsNew({ enrolmentId: null, status: 'failed', error: 'x' }, {}, enrolled), true);
  assert.equal(daEnrolmentResultIsNew({ enrolmentId: 'ENR-1', status: 'enroled', error: null }, {}, enrolled), false);
  const same = { finalStatus: 'failed', error: 'Course run closed' };
  assert.equal(daEnrolmentResultIsNew({ enrolmentId: null, status: 'failed', error: 'Course run closed' }, same, refused), false);
  assert.equal(daEnrolmentResultIsNew({ enrolmentId: null, status: 'failed', error: 'Other' }, same, refused), true);
});

test('Enhanced SFEC: the company answers, gets four steps, and its invoice email waits for the claim', () => {
  assert.equal(parsePlansSfec('yes'), true);
  assert.equal(parsePlansSfec('No'), false);
  assert.equal(parsePlansSfec(''), null);
  const company = {
    companyName: 'Acme Pte Ltd', uen: '201200696W', contactName: 'Jane Lim', contactDesignation: 'HR', contactPhone: '61234567',
    contactEmail: 'jane@acme.com', consentTerms: true, declarationTrue: true, declarationDocuments: true, documentTypes: ['cpf_contribution'], declarationVisible: true,
    learners: [{ fullName: 'Tan Mei Ling', identityType: 'NRIC', idType: 'Singapore Pink Identification Card', nric: 'S1234567D',
      dateOfBirth: '01-02-1990', email: 'mei@example.com', mobile: '91234567', qualification: 'Diploma', fundedBefore: 'No' }],
  };
  // A switch, Off by default (user rule, 2026-12-19): not answered = No, and never an error.
  const unanswered = validateCompanySubmission(company);
  assert.equal(unanswered.ok && unanswered.data.plansSfec, false);
  const no = validateCompanySubmission({ ...company, plansSfec: 'no' });
  assert.equal(no.ok && no.data.plansSfec, false);
  const yes = validateCompanySubmission({ ...company, plansSfec: 'yes' });
  assert.equal(yes.ok && yes.data.plansSfec, true);

  const steps = sfecApplySteps('Acme Training');
  assert.deepEqual(steps.map((s) => s.title), ['Unlock your Enhanced SFEC', 'Submit the claim', 'We request the payment', 'Send us the claim ID']);
  assert.match(steps[2].text, /Acme Training requests the payment/);
  const html = sfecApplyStepsHtml('A & B <Training>');
  for (const s of steps) assert.ok(html.includes(s.title));
  assert.ok(!html.includes('<Training>'));

  assert.equal(holdInvoiceForSfec({ plansSfec: true, sfecClaimRecorded: false }), true);
  assert.equal(holdInvoiceForSfec({ plansSfec: true, sfecClaimRecorded: true }), false);
  assert.equal(holdInvoiceForSfec({ plansSfec: false, sfecClaimRecorded: false }), false);
  assert.equal(holdInvoiceForSfec({ plansSfec: null, sfecClaimRecorded: false }), false);
});

test('a company invoice QuickBooks could not make stops the website order at E5', () => {
  const reason = companyInvoiceReviewReason({ error: 'Two QuickBooks customers match', employerOrgName: 'Acme Pte Ltd' })!;
  assert.match(reason, /^QuickBooks invoice for Acme Pte Ltd not made: Two QuickBooks customers match$/);
  assert.equal(orderEscalationKindOf(reason), 'invoice_failed');
  // A learner not SSG-enrolled yet is waiting, not a failure.
  assert.equal(companyInvoiceReviewReason({ error: '1 learner(s) not yet SSG-enrolled', isNotEnrolled: true }), null);
  assert.equal(companyInvoiceReviewReason({ error: '' }), null);
});
