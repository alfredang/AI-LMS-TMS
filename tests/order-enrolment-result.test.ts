import test from 'node:test';
import assert from 'node:assert/strict';
import { COMPANY_TPG_VERIFICATION_PENDING, companyLearnerOutcome, companyTpgOutcomeUnknown, enrolmentResultDecision, enrolmentResultItemsHtml, grantSummary, GRANT_NOT_ISSUED, personalLearnerOutcome } from '../lib/orderIntake/orderEnrolmentResultRule';
import { formDataRecipients } from '../lib/staffTeams/staffTeamRule';
import { DEFAULT_ORDER_EMAIL_TEMPLATES, withFormQrFirst } from '../lib/orderIntake/orderIntakeRule';
import { ORDER_REVIEW_TEAMS, orderReviewRecipients } from '../lib/staffTeams/staffTeamRule';

// User rules, 2026-12-17: the enrolment result To Finance, Cc Operations; a refused learner escalates.

test('outcomes and the once-per-result key', () => {
  assert.equal(companyLearnerOutcome({ enrolment_id: 'ENR-1', auto_enrol_status: 'pending' }), 'enrolled');
  assert.equal(companyLearnerOutcome({ auto_enrol_status: 'awaiting_verification' }), 'waiting');
  assert.equal(companyLearnerOutcome({ auto_enrol_status: 'failed' }), 'failed');
  assert.equal(personalLearnerOutcome({ status: 'failed' }), 'failed');
  const a = { name: 'Tan', nric: 'S1234567D', outcome: 'enrolled' as const, enrolmentId: 'ENR-1', error: null };
  const b = { name: 'Lim', nric: 'T0123456G', outcome: 'failed' as const, enrolmentId: null, error: 'Invalid NRIC' };
  const d = enrolmentResultDecision([a, b]);
  assert.equal(d.done, true);
  assert.match(d.reviewReason || '', /Lim \(Invalid NRIC\)/);
  assert.equal(enrolmentResultDecision([b, a]).key, d.key);
  assert.equal(enrolmentResultDecision([a, { ...b, outcome: 'waiting' }]).done, false);
  assert.doesNotMatch(enrolmentResultItemsHtml([a]), /S1234567D/);
});

test('a company TPGateway timeout waits for confirmation, including an older saved failure', () => {
  const timeout = 'enrolment: HTTPS request failed: Request timed out after 60000ms';
  const legacy = { auto_enrol_status: 'failed', auto_enrol_error: timeout };
  assert.equal(companyTpgOutcomeUnknown(new Error(timeout)), true);
  assert.equal(companyTpgOutcomeUnknown('SSG /tpg/enrolments returned 503'), true);
  assert.equal(companyTpgOutcomeUnknown('TGS-403: Please verify particulars of this trainee'), false);
  assert.equal(companyLearnerOutcome(legacy), 'waiting');
  assert.equal(companyLearnerOutcome({ auto_enrol_status: COMPANY_TPG_VERIFICATION_PENDING }), 'waiting');
  assert.equal(companyLearnerOutcome({ ...legacy, enrolment_id: 'ENR-2612-000001' }), 'enrolled');
  assert.equal(companyLearnerOutcome({ auto_enrol_status: 'failed', auto_enrol_error: 'enrolment: TGS-403' }), 'failed');
});

test('the result goes To Finance, Cc Operations', () => {
  const teams = { finance: [{ name: 'F', email: 'fin@x.com' }], operations: [{ name: 'O', email: 'ops@x.com' }] };
  assert.deepEqual(formDataRecipients('Company-sponsored', [], [], teams), { to: ['fin@x.com'], cc: ['ops@x.com'] });
  assert.ok(DEFAULT_ORDER_EMAIL_TEMPLATES.order_enrolment_result.body.includes('{ITEMS}'));
});

test('the SWDA form emails lead with the QR code, then the website link', () => {
  for (const key of ['swda_form_request', 'company_form_request'] as const) {
    const body = DEFAULT_ORDER_EMAIL_TEMPLATES[key].body;
    assert.ok(body.indexOf('{FORM_QR}') > 0 && body.indexOf('{FORM_QR}') < body.indexOf('{FORM_LINK}'), key);
  }
  const old = '<p>Hi</p>\n<p><a href="{FORM_LINK}">Open</a></p>';
  const fixed = withFormQrFirst(old);
  assert.ok(fixed.indexOf('{FORM_QR}') < fixed.indexOf('{FORM_LINK}'));
  assert.match(fixed, /Option 2/);
});

test('a failed enrolment escalates to the Operations team (user rule, 2026-12-17)', () => {
  const teams = {
    operations: [{ name: 'Ops One', email: 'Ops1@example.com' }, { name: 'Ops Two', email: 'ops2@example.com' }],
    finance: [{ name: 'Fin', email: 'fin@example.com' }],
  };
  // The escalation recipients stay first; the Operations team is added.
  assert.deepEqual(orderReviewRecipients(['lead@example.com', 'ops2@example.com'], teams),
    ['lead@example.com', 'ops2@example.com', 'ops1@example.com']);
  // Nobody else set: the first Operations member is the To.
  assert.deepEqual(orderReviewRecipients([], teams), ['ops1@example.com', 'ops2@example.com']);
  // Only Operations, never Finance.
  assert.ok(!orderReviewRecipients(['lead@example.com'], teams).includes('fin@example.com'));
  assert.deepEqual(ORDER_REVIEW_TEAMS, ['operations']);
});

// User rule, 2026-12-17: "add the learner to a class in TMS admin calendar only after the learner has
// enrolled to the TPG successfully with the enrollment ID, and the enrolment and grant info is sent
// to the Finance and Operation teams".
test('a learner is enrolled only with TPGateway\'s enrolment ID on record', () => {
  assert.equal(personalLearnerOutcome({ status: 'enrolled', enrolment_ref: 'ENR-2612-000001' }), 'enrolled');
  assert.equal(personalLearnerOutcome({ status: 'enrolled', enrolment_ref: '' }), 'waiting');
  assert.equal(personalLearnerOutcome({ status: 'submitted' }), 'waiting');
  assert.equal(companyLearnerOutcome({ enrolment_id: ' ', auto_enrol_status: 'enroled' }), 'waiting');
});

test('the result email lists each enrolled learner\'s enrolment ID and SSG grant', () => {
  assert.equal(grantSummary([]), GRANT_NOT_ISSUED);
  assert.equal(grantSummary([{ grantId: 'GRT-1', scheme: 'Baseline', amount: 350, status: 'Cancelled' }]), GRANT_NOT_ISSUED);
  assert.equal(grantSummary([
    { grantId: 'GRT-1', scheme: 'Baseline', amount: 350, status: 'Grant Estimated' },
    { grantId: 'GRT-2', scheme: 'MCES', amount: 140.5, status: null },
  ]), 'GRT-1 (Baseline) S$350.00; GRT-2 (MCES) S$140.50');
  const enrolled = { name: 'Tan', nric: 'S1234567D', outcome: 'enrolled' as const, enrolmentId: 'ENR-1', error: null };
  const html = enrolmentResultItemsHtml([{ ...enrolled, grant: 'GRT-1 (Baseline) S$350.00' }]);
  assert.match(html, /SSG grant/);
  assert.match(html, /ENR-1/);
  assert.match(html, /GRT-1 \(Baseline\) S\$350\.00/);
  // No grant from SSG yet: the email says so, it does not leave the cell empty.
  assert.match(enrolmentResultItemsHtml([enrolled]), new RegExp(GRANT_NOT_ISSUED));
  // The grant never changes the once-per-result key: a grant that arrives later sends no second email.
  assert.equal(enrolmentResultDecision([enrolled]).key, enrolmentResultDecision([{ ...enrolled, grant: 'GRT-1' }]).key);
});

test('a website order\'s learner is on the class only after the enrolment', () => {
  const fs = require('node:fs') as typeof import('node:fs');
  // The public form does not register an order's learner at submit.
  assert.match(fs.readFileSync('pages/api/public/enrolment-request.ts', 'utf8'), /row && !order \? await register\(row\)/);
  // A refused enrolment takes back the class place the enrolment step made.
  const enrol = fs.readFileSync('lib/learner/enrolDetailRequestOnTpg.ts', 'utf8');
  assert.match(enrol, /if \(!ok && local\.created\) await removeUnenrolledOrderPlace/);
  assert.match(enrol, /order_intake_id IS NOT NULL/);
});
