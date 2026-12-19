// User rule, 2026-12-19: a self-sponsored website order that came with every detail the SWDA / IBF
// Personal Form asks for skips the form and is enrolled directly; an incomplete one gets the form.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { normaliseIncomingOrder, orderDirectEnrol, orderLearnerPrefill } from '../lib/orderIntake/orderIntakeRule';

const read = (f: string) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const order = { sponsorship: 'self' as const, quantity: 1, buyerName: 'Tan Ah Kow', buyerEmail: 'ahkow@example.com', buyerPhone: '91234567' };
// S1234567D is the well-known valid sample NRIC.
const learner = { nric: 'S1234567D', dateOfBirth: '1985-04-12', nationality: 'Singapore Citizen' };

test('complete details: the form is skipped and the learner is enrolled directly', () => {
  const plan = orderDirectEnrol(order, { learner }, { ibf: false });
  assert.equal(plan.direct, true);
  if (plan.direct) {
    assert.equal(plan.details.nric, 'S1234567D');
    assert.equal(plan.details.sponsorshipType, 'Individual');
    assert.equal(plan.details.usesSfc, false);
    assert.equal(plan.ibfInfo, null);
  }
});

test('anything missing or invalid: the form is sent', () => {
  assert.equal(orderDirectEnrol(order, null, { ibf: false }).direct, false);
  assert.equal(orderDirectEnrol(order, {}, { ibf: false }).direct, false);
  for (const bad of [{ nric: '' }, { nric: 'S1234567A' }, { dateOfBirth: '' }, { nationality: 'Martian' }, { nationality: 'Foreigner' }]) {
    assert.equal(orderDirectEnrol(order, { learner: { ...learner, ...bad } }, { ibf: false }).direct, false, JSON.stringify(bad));
  }
  assert.equal(orderDirectEnrol({ ...order, buyerPhone: null }, { learner }, { ibf: false }).direct, false, 'no mobile');
  assert.equal(orderDirectEnrol({ ...order, buyerName: 'X1' }, { learner }, { ibf: false }).direct, false, 'bad name');
});

test('the form still decides who pays, several seats and SkillsFuture Credit', () => {
  assert.equal(orderDirectEnrol({ ...order, sponsorship: 'unknown' }, { learner }, { ibf: false }).direct, false);
  assert.equal(orderDirectEnrol({ ...order, sponsorship: 'company' }, { learner }, { ibf: false }).direct, false);
  assert.equal(orderDirectEnrol({ ...order, quantity: 2 }, { learner }, { ibf: false }).direct, false);
  assert.equal(orderDirectEnrol(order, { learner: { ...learner, usesSfc: true } }, { ibf: false }).direct, false);
  assert.equal(orderDirectEnrol(order, { learner: { ...learner, usesSfc: 'Yes' } }, { ibf: false }).direct, false);
});

test('an IBF class also needs its IBF-STS answers', () => {
  assert.equal(orderDirectEnrol(order, { learner }, { ibf: true }).direct, false);
  const ibf = { ibfBasedInSingapore: 'yes', ibfEmployerType: 'Not employed', ibfDeclaration: true };
  const plan = orderDirectEnrol(order, { learner: { ...learner, ibf } }, { ibf: true });
  assert.equal(plan.direct, true);
  if (plan.direct) assert.equal(plan.ibfInfo?.basedInSingapore, true);
});

test('the flow tries the direct path before the form email, and the chart draws the decision', () => {
  const flow = read('lib/orderIntake/orderIntake.ts');
  assert.ok(flow.indexOf('await skipFormWhenComplete(row, ctx, report, dryRun)') < flow.indexOf('await sendFormRequestEmail(formRequestKey('));
  assert.match(flow, /if \(!plan\.direct\) \{ report\.steps\.push\(/);
  const chart = read('components/training-provider/OrderEnrolmentFlowChart.tsx');
  assert.ok(chart.indexOf("{ id: 's-complete'") > 0 && chart.indexOf("{ id: 's-complete'") < chart.indexOf("{ id: 's-route'"));
});

// 2026-12-20: the receipt exactly as ai-mms builds it (MMD_Courses_Model_TmsRegistrationFeed::receipt and
// orderParties): a self-sponsored WSQ checkout now gives a Singapore mobile and "Will you use SkillsFuture
// Credit?", so it is enrolled with no Personal Form; Yes keeps the form, which opens on the claim step's switch.
const receipt = (learnerOver: Record<string, unknown> = {}, phone = '+65 9123 4567', sponsorship = 'Self-Sponsored') => ({
  orderId: 48500, orderItemId: 61001, registrationNumber: '100043100', courseCode: 'TGS-2023037589',
  person: { email: 'ahkow@example.com', name: 'Tan Ah Kow', phone },
  facts: { quantity: '1.0000', sponsorship, paymentMethod: 'bankpayment', fundingOption: 'cheque' },
  company: null,
  learner: { nric: 'S1234567D', dateOfBirth: '1985-04-12', nationality: 'Singapore Citizen', educationLevel: 'Diploma', usesSfc: false, ...learnerOver },
});
const planFor = (raw: ReturnType<typeof receipt>) => {
  const o = normaliseIncomingOrder(raw)!;
  return orderDirectEnrol({ sponsorship: o.sponsorship, quantity: o.quantity, buyerName: o.buyerName, buyerEmail: o.buyerEmail, buyerPhone: o.buyerPhone }, raw, { ibf: false });
};

test('an ai-mms self-sponsored WSQ receipt with every detail and No to SkillsFuture Credit skips the form', () => {
  const plan = planFor(receipt());
  assert.equal(plan.direct, true, JSON.stringify(plan));
  if (plan.direct) { assert.equal(plan.details.contactNumber, '91234567'); assert.equal(plan.details.traineeName, 'Tan Ah Kow'); }
});

test('Yes to SkillsFuture Credit, a landline, or a company order: the form is sent', () => {
  assert.equal(planFor(receipt({ usesSfc: true })).direct, false);
  assert.deepEqual(orderLearnerPrefill(receipt({ usesSfc: true })), { nationality: 'Singapore Citizen', nric: 'S1234567D', dateOfBirth: '1985-04-12', usesSfc: 'yes' });
  assert.equal(orderLearnerPrefill(receipt()).usesSfc, undefined);
  assert.equal(planFor(receipt({}, '6123 4567')).direct, false, 'landline');
  assert.equal(planFor(receipt({}, '+65 9123 4567', 'Employer-Sponsored')).direct, false, 'company always gets the Company Form');
});

test('ai-mms asks for the mobile and SkillsFuture Credit at step 2 and sends usesSfc', () => {
  const mms = path.join(__dirname, '..', '..', 'ai-mms');
  if (!fs.existsSync(mms)) return; // the storefront repo is not beside this one
  const helper = fs.readFileSync(path.join(mms, 'app/code/local/MMD/FundedPayment/Helper/Registration.php'), 'utf8');
  const feed = fs.readFileSync(path.join(mms, 'app/code/local/MMD/Courses/Model/TmsRegistrationFeed.php'), 'utf8');
  assert.match(helper, /sgMobileValid\(\$telephone\)/);
  assert.match(helper, /mmd_learner_uses_sfc/);
  assert.match(feed, /\$learner\['usesSfc'\]/);
});
