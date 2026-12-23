// User rule, 2026-12-19: a self-sponsored website order that came with every detail the SWDA / IBF
// Personal Form asks for skips the form and is enrolled directly; an incomplete one gets the form.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_ORDER_EMAIL_TEMPLATES, ORDER_EMAIL_REQUIRED_VARIABLE, ORDER_EMAIL_STAFF_KEYS, normaliseIncomingOrder, orderDirectEnrol,
  orderLearnerPrefill, orderLearnerSfcAmount, orderSfcProformaDue, orderSfcStepsHtml, sfcAmountToClaim,
} from '../lib/orderIntake/orderIntakeRule';
import { EMAIL_TEAM_CC } from '../lib/staffTeams/staffTeamRule';
import { GRANT_READ_GAP_MS, GRANT_READ_TRIES, grantReadAgain, personalLearnerOutcome } from '../lib/orderIntake/orderEnrolmentResultRule';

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

test('the form still decides who pays, several seats and a SkillsFuture Credit claim with no amount', () => {
  assert.equal(orderDirectEnrol({ ...order, sponsorship: 'unknown' }, { learner }, { ibf: false }).direct, false);
  assert.equal(orderDirectEnrol({ ...order, sponsorship: 'company' }, { learner }, { ibf: false }).direct, false);
  assert.equal(orderDirectEnrol({ ...order, quantity: 2 }, { learner }, { ibf: false }).direct, false);
  assert.equal(orderDirectEnrol(order, { learner: { ...learner, usesSfc: true } }, { ibf: false }).direct, false);
  assert.equal(orderDirectEnrol(order, { learner: { ...learner, usesSfc: 'Yes' } }, { ibf: false }).direct, false);
  for (const sfcAmount of [0, -5, 'abc', null]) {
    assert.equal(orderDirectEnrol(order, { learner: { ...learner, usesSfc: true, sfcAmount } }, { ibf: false }).direct, false, String(sfcAmount));
  }
});

// User rule, 2026-12-20: "skip to the proforma invoice subflow to send the proforma invoice to learner to apply
// for SFC ... regardless of the outcome of SkillsFuture Claim submission, always enrolled the learners to TPG
// and the class first".
test('SkillsFuture Credit = Yes with its amount skips the form too, and carries both to the request', () => {
  const plan = orderDirectEnrol(order, { learner: { ...learner, usesSfc: true, sfcAmount: 250.456 } }, { ibf: false });
  assert.equal(plan.direct, true, JSON.stringify(plan));
  if (plan.direct) { assert.equal(plan.details.usesSfc, true); assert.equal(plan.details.sfcAmount, 250.46); }
  assert.equal(orderLearnerSfcAmount({ sfcAmount: '120' }), 120);
  // No: no amount is kept, whatever the receipt says.
  const no = orderDirectEnrol(order, { learner: { ...learner, usesSfc: false, sfcAmount: 250 } }, { ibf: false });
  if (no.direct) { assert.equal(no.details.usesSfc, false); assert.equal(no.details.sfcAmount ?? null, null); }
});

test('the proforma email is owed only to the learner of a skipped form, once', () => {
  const r = { sponsorship_type: 'Individual', uses_sfc: true, sfc_claim_id: null, sfc_proforma_sent_at: null, status: 'submitted' };
  assert.equal(orderSfcProformaDue(r), true);
  assert.equal(orderSfcProformaDue({ ...r, status: 'enrolled' }), true, 'tried again after the enrolment when it could not go before');
  assert.equal(orderSfcProformaDue({ ...r, status: 'failed' }), true);
  assert.equal(orderSfcProformaDue({ ...r, uses_sfc: false }), false);
  assert.equal(orderSfcProformaDue({ ...r, sfc_claim_id: '2005163226' }), false, 'the form took the claim');
  assert.equal(orderSfcProformaDue({ ...r, sfc_proforma_sent_at: '2026-12-20' }), false);
  assert.equal(orderSfcProformaDue({ ...r, sponsorship_type: 'Employer' }), false);
  assert.equal(sfcAmountToClaim(500, 327), 327, 'never more than the net fee');
  assert.equal(sfcAmountToClaim(100, 327), 100);
  assert.equal(sfcAmountToClaim(null, 327), 327);
});

test('the proforma email is a template To the learner, Cc Finance, and tells the class does not wait', () => {
  assert.ok(DEFAULT_ORDER_EMAIL_TEMPLATES.order_sfc_proforma.body.includes(`{${ORDER_EMAIL_REQUIRED_VARIABLE.order_sfc_proforma?.name}}`));
  assert.ok(!ORDER_EMAIL_STAFF_KEYS.includes('order_sfc_proforma'));
  assert.deepEqual(EMAIL_TEAM_CC.order_sfc_proforma, ['finance']);
  const html = orderSfcStepsHtml({ mySkillsFutureLink: 'https://msf.example/c', proformaLink: 'https://tms.example/p', amount: 'S$250.00', companyName: 'Acme <Training>' });
  assert.match(html, /S\$250\.00/);
  assert.match(html, /https:\/\/msf\.example\/c/);
  assert.match(html, /do not wait for the claim/);
  assert.match(html, /Acme &lt;Training&gt;/);
});

test('the flow emails the proforma before it enrols, never waits for it, and the charts draw it', () => {
  const flow = read('lib/orderIntake/orderIntake.ts');
  const proformaAt = flow.indexOf('await sendOrderSfcProformas(row.id, ctx, { dryRun })');
  assert.ok(proformaAt > 0 && proformaAt < flow.indexOf('await enrolDetailRequestOnTpg(request, null, { deferClassSettle: true });'));
  // Its result is only reported: nothing returns or stops on it.
  assert.match(flow, /report\.steps\.push\(\.\.\.await sendOrderSfcProformas\(/);
  const sender = read('lib/orderIntake/orderSfcProforma.ts');
  assert.match(sender, /createProforma\(/);
  assert.match(sender, /sfc_proforma_sent_at IS NULL RETURNING id/);
  assert.doesNotMatch(sender, /throw /);
  const chart = read('components/training-provider/OrderEnrolmentFlowChart.tsx');
  const at = chart.indexOf("{ id: 's-complete'");
  assert.ok(chart.slice(at, at + 500).includes('opens: PROFORMA_SUBFLOW'));
  assert.match(chart, /the enrolment never waits for the claim/);
  const phases = read('components/training-provider/financeFlowPhases.ts');
  assert.match(phases, /id: 'p-start-order'/);
  assert.match(phases, /id: 'p-end-order'/);
});

test('the pass that enrols a learner also reports the result and settles the class', () => {
  // 2026-12-20: order 100043051 was enrolled on TPGateway, but the pass kept the request it had read before
  // the enrolment, saw no enrolment ID, and left the result email, the class and the trainer invitation
  // to the next order (100043050 had waited 65 minutes the same way).
  const flow = read('lib/orderIntake/orderIntake.ts');
  const loop = flow.slice(flow.indexOf('A form the submit-time enrolment never reached'), flow.indexOf('// Enrolled = TPGateway\'s enrolment ID is on record'));
  assert.match(loop, /request\.enrolment_ref = outcome\.request\?\.enrolmentRef \?\? request\.enrolment_ref/);
  assert.equal(personalLearnerOutcome({ status: 'enrolled', enrolment_ref: null }), 'waiting');
  assert.equal(personalLearnerOutcome({ status: 'enrolled', enrolment_ref: 'ENR-2612-073136' }), 'enrolled');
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
// Credit?", so it is enrolled with no Personal Form; Yes with the amount to claim (sfcAmount) skips it too and gets
// the proforma by email; Yes with no amount keeps the form, which opens on the claim step's switch.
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

test('Yes to SkillsFuture Credit with no amount, a landline, or a company order: the form is sent', () => {
  assert.equal(planFor(receipt({ usesSfc: true })).direct, false);
  assert.equal(planFor(receipt({ usesSfc: true, sfcAmount: 200 })).direct, true);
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
  assert.match(feed, /\$learner\['sfcAmount'\]/);
});

test('the enrolled learner\'s class place is tagged as the order\'s, so the class and the storefront status do not wait for the SSG sync', () => {
  // 2026-12-20, order 100043051: the place made by the enrolment step kept source enrolment-request, which
  // calendarHasLearnersSql does not count, so the storefront was not told Enrolled until the 3-hourly sync.
  const flow = read('lib/orderIntake/orderIntake.ts');
  assert.match(flow, /const company = row\.form_kind === 'company'/);
  assert.match(flow, /if \(!company\) \{\s+if \(!dryRun\) await tagOrderClassPlaces\(row\);\s+if \(!row\.start_date/);
  const sql = flow.slice(flow.indexOf('export const TAG_ORDER_CLASS_PLACES_SQL'), flow.indexOf('async function tagOrderClassPlaces'));
  assert.match(sql, /r\.status = 'enrolled'/);
  assert.match(sql, /enrolment_ref[^\n]*IS NOT NULL/);
  assert.match(sql, /e\.raw_data->>'source' = 'enrolment-request'/);
  assert.match(read('lib/calendar/myCalendarRule.ts'), /raw_data->>'source' = '\$\{STOREFRONT_ORDER_ENROLMENT_SOURCE\}'/);
});

test('the result email asks TPGateway again for the grant before it says "Not issued by SSG yet"', () => {
  // 2026-12-20, order 100043051: SSG had applied two grants, but the email went with "Not issued by SSG yet"
  // because one read came back empty. SSG applies the grant by itself, a few seconds after the enrolment.
  assert.ok(GRANT_READ_TRIES >= 3 && GRANT_READ_TRIES * GRANT_READ_GAP_MS <= 30_000, 'a few reads, inside the order lock\'s 30 s');
  assert.equal(grantReadAgain(0, 1), true);
  assert.equal(grantReadAgain(0, 0), false, 'every enrolled learner has a grant: no more reads');
  assert.equal(grantReadAgain(GRANT_READ_TRIES - 1, 1), false, 'tries used up: the email goes and says so');
  const flow = read('lib/orderIntake/orderIntake.ts');
  const fn = flow.slice(flow.indexOf('export async function withLearnerGrants('), flow.indexOf('The enrolment data of a company order as the Excel file'));
  assert.match(fn, /grantReadAgain\(attempt, without\)/);
  assert.match(fn, /if \(!r\.success\) console\.warn/);
});
