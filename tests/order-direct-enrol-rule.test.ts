// User rule, 2026-12-19: a self-sponsored website order that came with every detail the SWDA / IBF
// Personal Form asks for skips the form and is enrolled directly; an incomplete one gets the form.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { orderDirectEnrol } from '../lib/orderIntake/orderIntakeRule';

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
