import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { claimNoteHtml, otherDatesHtml, refundHtml, typedAmount } from '../lib/reschedule/withdrawalFollowUpRule';
import { learnerItemsHtml } from '../lib/enrolment/learnerCancellationRule';
import type { CancelStep } from '../lib/enrolment/enrolmentCancellationRule';
import { sfcLine } from '../lib/reschedule/withdrawalSfcClaimRule';
import { STOREFRONT_CLASS_CHANGE_SCHEMA_SQL } from '../lib/reschedule/storefrontClassChangeRule';
import { DEFAULT_ORDER_EMAIL_TEMPLATES, ORDER_EMAIL_VARIABLES, renderOrderEmail } from '../lib/orderIntake/orderIntakeRule';
import { ORDER_EMAIL_KEYS } from '../lib/orderIntake/orderIntakeSettings';
import { ccWithTeams } from '../lib/staffTeams/staffTeamRule';
import { SOP_EMAILS } from '../lib/sop/sopEmailRule';
import { CLASS_WITHDRAWAL_PHASES } from '../components/training-provider/sharedSubflowPhases';

// User request 2027-01-02: the learner fills in the withdrawal form, that cancels, "then you can send
// the class cancellation email with all details".

const read = (file: string) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const KEY = 'learner_withdrawal';
const steps: CancelStep[] = [
  { key: 'tpg', label: 'TPGateway enrolment', ref: 'ENR-2701-000001', result: 'done', detail: 'Cancelled' },
  { key: 'sfc', label: 'SkillsFuture Credit claim', ref: '2600012345', result: 'done', detail: 'Cancelled' },
  { key: 'invoice', label: 'Net fee invoice', ref: 'TC27-0102-000001', result: 'done', detail: 'Deleted' },
];

test('the refund part repeats the form and promises nothing', () => {
  assert.equal(typedAmount('SGD 1,429.00'), 1429);
  assert.equal(typedAmount('None'), 0);
  const html = refundHtml({ orderRef: '100043051', netAmountPaid: '$429', sfcClaimed: '$0', refundAmount: '$429' });
  assert.match(html, /100043051/);
  assert.match(html, /within 7 working days/);
  assert.doesNotMatch(html, /SkillsFuture Credit claimed/);
  const none = refundHtml({ orderRef: null, netAmountPaid: null, sfcClaimed: null, refundAmount: '0' });
  assert.match(none, /Refund requested<\/td><td[^>]*>None/);
  assert.doesNotMatch(none, /7 working days/);
  assert.match(refundHtml({ orderRef: '<b>x</b>', netAmountPaid: null, sfcClaimed: null, refundAmount: null }), /&lt;b&gt;x/);
});

test('the claim sentence only for a claim that was cancelled', () => {
  assert.match(claimNoteHtml(steps), /submit a new claim/);
  assert.equal(claimNoteHtml(steps.map((s) => (s.key === 'sfc' ? { ...s, result: 'check' as const } : s))), '');
});

test('other dates never hold the email back', () => {
  assert.equal(otherDatesHtml([], null), '');
  assert.match(otherDatesHtml([], 'https://www.example.com/course.html'), /https:\/\/www\.example\.com\/course\.html/);
});

test('one email with every number, as the learner asked: no apology for a cancelled class', () => {
  assert.ok(ORDER_EMAIL_KEYS.includes(KEY));
  const t = DEFAULT_ORDER_EMAIL_TEMPLATES[KEY];
  const used = [...new Set(`${t.subject} ${t.body}`.match(/\{[A-Z_]+\}/g) || [])].map((v) => v.slice(1, -1));
  for (const name of used) assert.ok(ORDER_EMAIL_VARIABLES[KEY].includes(name), name);
  const mail = renderOrderEmail(t, {
    ...Object.fromEntries(used.map((n) => [n, n])), LEARNER_NAME: 'Tan Ah Kow', CANCELLED_ITEMS: learnerItemsHtml(steps, { runId: '1361800', cause: 'enrolment' }),
    CLAIM_NOTE: claimNoteHtml(steps), REFUND_DETAILS: refundHtml({ orderRef: '1', netAmountPaid: '', sfcClaimed: '', refundAmount: '' }), OTHER_DATES: '',
  });
  for (const ref of ['ENR-2701-000001', '2600012345', 'TC27-0102-000001']) assert.ok(mail.html.includes(ref), ref);
  assert.doesNotMatch(mail.html, /\{[A-Z_]+\}|unforeseen/);
});

test('Finance and Operations are on the Cc, the learner is not', () => {
  const teams = { finance: [{ name: 'F', email: 'fin@tp.sg' }], operations: [{ name: 'O', email: 'ops@tp.sg' }] } as any;
  assert.deepEqual(ccWithTeams(KEY, ['a@tp.sg', 'learner@mail.com'], teams, ['learner@mail.com']), ['a@tp.sg', 'fin@tp.sg', 'ops@tp.sg']);
});

test('the website is told who emails; without its flag nothing changes', () => {
  const api = read('pages/api/external/withdrawal-request.ts');
  assert.match(api, /tmsEmailsLearner/);
  assert.match(api, /learnerEmail/);
  assert.match(api, /queueWithdrawalFollowUp\(/);
  const src = read('lib/reschedule/withdrawalFollowUp.ts');
  // Claimed before it is sent, given back when it did not go, and never for a stopped request.
  assert.ok(src.indexOf('SET learner_emailed_at = NOW()') < src.indexOf('sendViaGmailOAuth({'));
  assert.ok(src.indexOf('SET learner_emailed_at = NULL') > src.indexOf('sendViaGmailOAuth({'));
  assert.match(src, /isStopped\(`change:/);
  // An enrolment still live on TPGateway keeps its invoices.
  assert.match(src, /state === 'cancelled' && ref\) \{\s+return cleanUpCancelledEnrolment\(/);
  assert.match(read('instrumentation.ts'), /startWithdrawalFollowUps/);
});

test('the chart, the emails list and the migration say the same', () => {
  const ids = CLASS_WITHDRAWAL_PHASES.flatMap((p) => p.nodes.map((n) => n.id));
  const order = ['w-done', 'w-tpg-off', 'w-invoices', 'w-mail'].map((id) => ids.indexOf(id));
  assert.ok(order.every((n, i) => n >= 0 && (!i || n > order[i - 1])), String(order));
  assert.ok(SOP_EMAILS['class-withdrawal'].some((e) => (e.cc as any)?.template === KEY));
  const sql = read('database/migrations/storefront_class_change.sql');
  for (const col of ['follow_up_steps', 'learner_emailed_at', 'follow_up_error']) {
    assert.ok(sql.includes(col) && STOREFRONT_CLASS_CHANGE_SCHEMA_SQL.includes(col), col);
  }
});
