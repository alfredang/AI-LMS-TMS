import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { asrCheckDue, asrCheckSteps, signedSummary, unsignedLearners, unsignedRows, type AsrLearner } from '../lib/assessment/asrSignatureRule';
import { asrClassFacts, type AsrClassRow } from '../lib/assessment/asrExecutionRule';
import { executionStatus, settleSteps } from '../lib/sop/workflowExecutionRule';
import { SOP_FLOW_JOBS } from '../lib/sop/sopFlowStatusRule';
import { SOP_EMAILS } from '../lib/sop/sopEmailRule';
import { EMAIL_TEAM_CC, SOP_STOPPED_TEAM_CC } from '../lib/staffTeams/staffTeamRule';
import { DEFAULT_ORDER_EMAIL_TEMPLATES, ORDER_EMAIL_REQUIRED_VARIABLE, ORDER_EMAIL_VARIABLES, renderOrderEmail } from '../lib/orderIntake/orderIntakeRule';

// User request, 2027-01-01: "add the daily check to the TMS, show the agentic workflow and execution on the TMS".
const src = (p: string) => readFileSync(p, 'utf8');
const L = (name: string, learnerSigned: boolean, assessorSigned: boolean): AsrLearner => ({ name, learnerSigned, assessorSigned });
const MIXED = [L('Ann', true, true), L('Ben', false, false), L('Cai', true, false)];

test('a day class is checked at 5 PM and an evening class at 9 PM, before it ends', () => {
  for (const end of ['18:00', '18:30', '13:00', null, '']) assert.equal(asrCheckDue(end, '17:00'), true, String(end));
  for (const end of ['20:00', '22:00', '22:15']) assert.equal(asrCheckDue(end, '17:00'), false, end);
  for (const end of ['20:00', '22:00', '22:15', '23:30']) assert.equal(asrCheckDue(end, '21:00'), true, end);
  assert.match(src('lib/scheduler/scheduler.ts'), /id: 'asr_signature_check',[\s\S]{0,1200}cron_expression: '0 17,21 \* \* \*'[\s\S]{0,250}default_enabled: false/);
});

test('a record is complete only with both signatures, and the email says which is missing', () => {
  assert.deepEqual(unsignedLearners(MIXED).map((l) => l.name), ['Ben', 'Cai']);
  assert.deepEqual(unsignedRows(MIXED), [['Ben', 'Not signed', 'Not signed'], ['Cai', 'Signed', 'Not signed']]);
  assert.equal(signedSummary(MIXED), '1 of 3 records signed by both the learner and the assessor');
  const template = DEFAULT_ORDER_EMAIL_TEMPLATES.asr_signature_reminder;
  const used = [...`${template.subject}${template.body}`.matchAll(/\{([A-Z_]+)\}/g)].map((m) => m[1]);
  for (const name of used) assert.ok(ORDER_EMAIL_VARIABLES.asr_signature_reminder.includes(name), name);
  assert.equal(ORDER_EMAIL_REQUIRED_VARIABLE.asr_signature_reminder?.name, 'ITEMS');
  const mail = renderOrderEmail(template, Object.fromEntries(ORDER_EMAIL_VARIABLES.asr_signature_reminder.map((v) => [v, `<${v}>`])));
  assert.ok(mail.html.includes('<ITEMS>') && mail.html.includes('&lt;TRAINER_NAME&gt;'));
});

test('the run shows who has not signed, and a reminder that did not go is Failed', () => {
  const cls = { runCode: '1', courseTitle: 'Course', learners: MIXED, result: 'emailed' };
  const ok = asrCheckSteps([cls], 1);
  assert.equal(executionStatus(ok), 'completed');
  assert.match(ok[1].detail!, /Run 1 Course: 1 of 3 .*Not complete: Ben, Cai/);
  assert.equal(asrCheckSteps([{ ...cls, learners: [MIXED[0]], result: 'every record signed' }], 0)[2].status, 'skipped');
  const bad = asrCheckSteps([{ ...cls, result: 'error: Gmail refused' }], 0);
  assert.deepEqual(bad.map((s) => s.status), ['completed', 'completed', 'failed']);
});

const row = (o: Partial<AsrClassRow>): AsrClassRow => ({
  learners: MIXED, reminded_at: null, template: 'https://docs.google.com/document/d/1MdDOGpLXCWg13hHZEcGiUr_lYEzejC8B/edit', records: 2, learner_signed: 2, trainer_signed: 1,
  last_signed_at: '2026-12-30T08:00:00Z', missing: 0, missing_names: null, errors: null, last_made_at: '2026-12-30T08:01:00Z', ended: true, email_due_passed: true,
  emailed_at: '2026-12-30T11:00:00Z', email_error: null, ...o,
});
const run = (o: Partial<AsrClassRow>) => { const s = settleSteps(asrClassFacts(row(o))); return { s, status: executionStatus(s) }; };

test('a class that ended with a signature missing is Failed with the names, and Completed once all have signed', () => {
  const bad = run({});
  assert.equal(bad.status, 'failed');
  assert.match(bad.s[0].detail!, /2 of 3 signed\. Not signed for: Ben/);
  assert.match(bad.s[1].detail!, /1 of 3 signed\. Not signed for: Ben, Cai/);
  assert.equal(run({ learners: MIXED.map((l) => L(l.name, true, true)) }).status, 'completed');
  assert.equal(run({ ended: false, emailed_at: null, email_due_passed: false }).status, 'processing');
  assert.equal(run({ reminded_at: '2026-12-30T09:00:00Z' }).s[2].status, 'completed');
});

test('a class nobody signed in is on the Execution tab as Failed, with nothing to make or email', () => {
  const none = run({ learners: [L('Ben', false, false)], records: 0, learner_signed: 0, trainer_signed: 0, last_signed_at: null, last_made_at: null, emailed_at: null });
  assert.deepEqual(none.s.map((s) => s.status), ['failed', 'failed', 'skipped', 'skipped', 'skipped']);
});

test('the check only reminds: it never writes a signature, previews by default and can be stopped', () => {
  for (const f of ['lib/assessment/asrSignatureCheck.ts', 'lib/assessment/asrSignatures.ts']) {
    assert.doesNotMatch(src(f), /(INSERT INTO|UPDATE|DELETE FROM) assessment_summary_record/, f);
  }
  assert.match(src('lib/assessment/asrSignatureCheck.ts'), /dryRun = options\.dryRun !== false/);
});

test('the subflow is on the page, called by Delivery and Assessment, with its job, email and executions', () => {
  assert.deepEqual(SOP_FLOW_JOBS['asr-signing'], ['asr_signature_check']);
  assert.ok(SOP_FLOW_JOBS['lesson-delivery'].includes('asr_signature_check'));
  for (const id of ['asr-signing', 'lesson-delivery']) assert.ok(SOP_EMAILS[id].some((e) => /not signed/.test(e.name)), id);
  assert.deepEqual(EMAIL_TEAM_CC.asr_signature_reminder, ['operations']);
  assert.deepEqual(SOP_STOPPED_TEAM_CC['asr-signing'], ['operations']);
  const chart = src('components/training-provider/TrainingDeliveryFlowChart.tsx');
  assert.match(chart, /id: 'a-asr'[^\n]*opens: \{ id: 'asr-signing'/);
  for (const id of ['g-learner', 'g-trainer', 'g-class', 'g-signed', 'g-sent', 'g-complete']) assert.ok(chart.includes(`id: '${id}'`), id);
  assert.match(src('components/training-provider/WorkflowGuidesView.tsx'), /phases: ASR_SIGNING_SUBFLOW_PHASES/);
  assert.match(src('lib/sop/workflowExecutions.ts'), /'asr-signing': \[summaryRecords\]/);
});
