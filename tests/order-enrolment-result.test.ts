import test from 'node:test';
import assert from 'node:assert/strict';
import { companyLearnerOutcome, enrolmentResultDecision, enrolmentResultItemsHtml, personalLearnerOutcome } from '../lib/orderIntake/orderEnrolmentResultRule';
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
