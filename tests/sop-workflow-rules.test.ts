import test from 'node:test';
import assert from 'node:assert/strict';
import { SOP_EMAILS, sopEmailRows, splitSopAddresses, type SopAddressFacts } from '../lib/sop/sopEmailRule';
import { SOP_FLOW_JOBS, sopFlowAlertKey, sopFlowStatus } from '../lib/sop/sopFlowStatusRule';

const facts: SopAddressFacts = {
  provider: { support_email: 'support@x.sg', certificate_email_cc: 'a@x.sg; b@x.sg', final_course_confirmation_email_cc: 'support@x.sg, c@x.sg' },
  templates: { staff_form_data: { to: 'staff@x.sg', cc: 'boss@x.sg' } },
  scheduler: { daily_trainer_gap_reminder: 'one@x.sg, two@x.sg, three@x.sg' },
  env: { FUNDING_REMINDER_RECIPIENTS: 'fund@x.sg' },
};
const now = new Date('2026-12-16T04:00:00Z');
const job = (id: string, extra: object = {}) => ({ id, name: id, enabled: true, last_status: 'success', last_run_at: '2026-12-16T03:00:00Z', ...extra });

test('addresses are split on commas, semicolons and lines, without duplicates', () => {
  assert.deepEqual(splitSopAddresses('A@x.sg; b@x.sg\na@x.sg, not-an-address'), ['a@x.sg', 'b@x.sg']);
});

test('a class email goes To the template address, else the support email, and Cc drops the To address', () => {
  const row = sopEmailRows('class-processes', facts)[0];
  assert.deepEqual(row.to.addresses, ['support@x.sg']);
  assert.deepEqual(row.cc.addresses, ['c@x.sg']);
});

test('a learner email names the person and reads its Cc list from the data', () => {
  const cert = sopEmailRows('certificate', facts)[0];
  assert.equal(cert.to.text, 'The learner (registered email)');
  assert.deepEqual(cert.cc.addresses, ['a@x.sg', 'b@x.sg']);
});

test('a Scheduler list is first To, the others Cc; an env list falls through to the next name', () => {
  const rows = sopEmailRows('lesson-delivery', facts);
  assert.deepEqual(rows[0].to.addresses, ['fund@x.sg']);
  const reminder = sopEmailRows('trainer-invitation', facts).find((r) => r.name === 'Daily trainer reminder');
  assert.deepEqual(reminder?.to.addresses, ['one@x.sg']);
  assert.deepEqual(reminder?.cc.addresses, ['two@x.sg', 'three@x.sg']);
});

test('every workflow with jobs or emails is known to both rules', () => {
  for (const id of Object.keys(SOP_EMAILS)) assert.ok(id in SOP_FLOW_JOBS, `${id} has no status entry`);
});

test('a workflow with no scheduled job is Active (manual)', () => {
  const s = sopFlowStatus({ workflowId: 'support-ticketing', jobs: [], runtimeEnabled: true, now });
  assert.equal(s.state, 'active'); assert.equal(s.reason, 'manual');
});

test('all jobs off, or no scheduler here, is Inactive', () => {
  assert.equal(sopFlowStatus({ workflowId: 'certificate', jobs: [job('auto_create_certificates', { enabled: false })], runtimeEnabled: true, now }).reason, 'job_off');
  assert.equal(sopFlowStatus({ workflowId: 'certificate', jobs: [job('auto_create_certificates')], runtimeEnabled: false, now }).reason, 'scheduler_off');
});

test('a failed last run is Stopped and names the job; a switched-off failed job is ignored', () => {
  const s = sopFlowStatus({ workflowId: 'certificate', jobs: [job('auto_create_certificates', { last_status: 'error: HTTP 500' })], runtimeEnabled: true, now });
  assert.equal(s.state, 'stopped'); assert.match(s.detail, /HTTP 500/);
  assert.equal(sopFlowAlertKey('certificate', s), 'sop_flow_stopped:certificate:auto_create_certificates:job_failed');
  const mixed = sopFlowStatus({ workflowId: 'class-processes', runtimeEnabled: true, now, jobs: [
    job('auto_send_funded_class_confirmation'), job('auto_send_funded_class_welcome', { enabled: false, last_status: 'error: old' })] });
  assert.equal(mixed.state, 'active');
});

test('a run started over 60 minutes ago and not finished is Stopped; a fresh one is Active', () => {
  const hung = job('auto_create_certificates', { last_started_at: '2026-12-16T02:30:00Z', last_run_at: '2026-12-16T02:00:00Z' });
  assert.equal(sopFlowStatus({ workflowId: 'certificate', jobs: [hung], runtimeEnabled: true, now }).reason, 'job_hung');
  const fresh = job('auto_create_certificates', { last_started_at: '2026-12-16T03:55:00Z', last_run_at: '2026-12-16T03:50:00Z' });
  assert.equal(sopFlowStatus({ workflowId: 'certificate', jobs: [fresh], runtimeEnabled: true, now }).state, 'active');
});

test('the Proforma Invoice Subflow is Active with no job: the form and enrolments start it (2026-12-18)', () => {
  assert.equal(sopFlowStatus({ workflowId: 'proforma-invoice', jobs: [job('auto_generate_proforma_invoices', { enabled: false })], runtimeEnabled: true, now }).state, 'active');
});

test('Delivery and Assessment: the last-day trainer emails take the whole Scheduler CC list, else the company column (2026-12-17)', async () => {
  const { sopEmailRows } = await import('../lib/sop/sopEmailRule');
  const facts = { provider: { feedback_email_cc: 'fb@example.com', email_user: 'box@example.com' }, templates: {}, env: {},
    scheduler: { auto_send_class_evaluation: 'a@example.com, t@example.com' } };
  const rows = sopEmailRows('lesson-delivery', facts);
  assert.deepEqual(rows.find((r) => r.name === 'Class Evaluation (trainer)')?.cc.addresses, ['a@example.com', 't@example.com']);
  assert.deepEqual(rows.find((r) => r.name === 'Assessment Summary Records (trainer)')?.cc.addresses, ['box@example.com']);
});

// User requests, 2026-12-17: the Certificate Subflow is an animated chart called by Lesson Delivery,
// runs daily at 6:30 PM, and its email goes To the learner alone, Cc the Operations team.
test('Certificate Subflow: called by Lesson Delivery, daily 6:30 PM, learner To and Operations team Cc', async () => {
  const fs = await import('node:fs');
  const read = (p: string) => fs.readFileSync(p, 'utf8');
  const { ccWithTeams, EMAIL_TEAM_CC } = await import('../lib/staffTeams/staffTeamRule');
  assert.deepEqual(EMAIL_TEAM_CC.certificate, ['operations']);
  const teams = { operations: [{ name: 'Ops', email: 'Ops@x.sg' }, { name: 'Learner', email: 'learner@x.sg' }] };
  assert.deepEqual(ccWithTeams('certificate', ['cc@x.sg', ''], teams, ['learner@x.sg']), ['cc@x.sg', 'ops@x.sg']);
  assert.match(read('lib/services/certificateDelivery.ts'), /ccWithTeams\('certificate'/);
  assert.match(read('lib/scheduler/scheduler.ts'), /id: 'auto_create_certificates',[\s\S]{0,900}cron_expression: '30 18 \* \* \*'/);
  const chart = read('components/training-provider/TrainingDeliveryFlowChart.tsx');
  assert.match(chart, /opens: \{ id: 'certificate', label: 'Open the Certificate Subflow' \}/);
  assert.match(chart, /opens: \{ id: 'lesson-delivery'/);
  const page = read('components/training-provider/WorkflowGuidesView.tsx');
  assert.match(page, /title: 'Certificate Subflow'/);
  assert.match(page, /flowChart: 'certificate-subflow'/);
  assert.equal(SOP_EMAILS.certificate[0].note?.includes('Operations team'), true);
});

test('a Stopped alert of Lesson Delivery and the Certificate Subflow copies the Operations team', () => {
  const { sopStoppedRecipients, SOP_STOPPED_TEAM_CC } = require('../lib/staffTeams/staffTeamRule');
  const teams = { operations: [{ name: 'Ops', email: 'Ops@x.sg' }, { name: 'Admin', email: 'admin@x.sg' }] };
  assert.deepEqual(SOP_STOPPED_TEAM_CC['lesson-delivery'], ['operations']);
  assert.deepEqual(sopStoppedRecipients(['admin@x.sg', 'cc@x.sg'], 'lesson-delivery', teams), ['admin@x.sg', 'cc@x.sg', 'ops@x.sg']);
  assert.deepEqual(sopStoppedRecipients([], 'certificate', teams), ['ops@x.sg', 'admin@x.sg']);
  assert.deepEqual(sopStoppedRecipients(['admin@x.sg'], 'proforma-invoice', teams), ['admin@x.sg']);
  const fs = require('fs');
  assert.match(fs.readFileSync('lib/sop/sopFlowStatus.ts', 'utf8'), /sopStoppedRecipients\(base/);
  const chart = fs.readFileSync('components/training-provider/TrainingDeliveryFlowChart.tsx', 'utf8');
  assert.match(chart, /no: DELIVERY_JOB_FAILED/);
  assert.match(chart, /Cc the Operations team \(Company Setting → Teams\), once a day/);
});

// User request, 2026-12-17: Pre Class Info keeps the emails before the class; the class, its last-day trainer
// emails and the certificate are the Delivery and Assessment Agentic Flow, which the class box opens.
test('Pre Class Info stops at the class; Delivery and Assessment holds the after-class jobs and emails', () => {
  const fs = require('node:fs');
  assert.deepEqual(SOP_FLOW_JOBS['class-processes'].filter((j: string) => /evaluation|asr|certificate/.test(j)), []);
  for (const j of ['auto_send_class_evaluation', 'auto_send_asr_to_assessor', 'auto_create_certificates']) {
    assert.ok(SOP_FLOW_JOBS['lesson-delivery'].includes(j), j);
  }
  const preClass = SOP_EMAILS['class-processes'].map((e) => e.name).join('|');
  assert.doesNotMatch(preClass, /Evaluation|Summary Records|Certificate/i);
  const chart = fs.readFileSync('components/training-provider/TrainingDeliveryFlowChart.tsx', 'utf8');
  const pre = chart.slice(chart.indexOf('export const CLASS_PROCESS_PHASES'));
  assert.doesNotMatch(pre.slice(0, pre.indexOf('const TrainingDeliveryFlowChart')), /e-asr|z-cert|e-eval/);
  assert.match(pre, /id: 'w-class'[^\n]*opens: \{ id: 'lesson-delivery'/);
  // User request, 2026-12-18: the late-learner catch-up is drawn before the class.
  assert.match(pre, /id: 'l-late'[^\n]*Late learners caught up/);
  assert.ok(pre.indexOf("id: 'l-late'") < pre.indexOf("id: 'w-class'"));
  assert.match(chart.slice(0, chart.indexOf('export const CERTIFICATE_SUBFLOW_PHASES')), /id: 'e-asr-mail'/);
});

// User request, 2026-12-18: the Class Evaluation is a subflow called by Delivery and Assessment, sent in the evening
// To the trainer, Cc the job's CC Recipients (data in Scheduler, never addresses in code), then posted as course reviews.
test('Class Evaluation Subflow: called by Delivery and Assessment, 7:30 PM, Scheduler Cc, website reviews', () => {
  const fs = require('node:fs');
  const read = (p: string) => fs.readFileSync(p, 'utf8');
  assert.deepEqual(SOP_FLOW_JOBS['class-evaluation'], ['auto_send_class_evaluation']);
  assert.ok(SOP_FLOW_JOBS['lesson-delivery'].includes('auto_send_class_evaluation'));
  const facts = { provider: { feedback_email_cc: 'fb@example.com' }, templates: {}, env: {},
    scheduler: { auto_send_class_evaluation: 'a@example.com, t@example.com' } };
  const row = sopEmailRows('class-evaluation', facts)[0];
  assert.equal(row.name, 'Class Evaluation (trainer)');
  assert.deepEqual(row.cc.addresses, ['a@example.com', 't@example.com']);
  assert.ok(sopEmailRows('lesson-delivery', facts).some((r) => r.name === 'Class Evaluation (trainer)'));
  assert.match(read('lib/scheduler/scheduler.ts'), /id: 'auto_send_class_evaluation',[\s\S]{0,900}cron_expression: '30 19 \* \* \*'/);
  const chart = read('components/training-provider/TrainingDeliveryFlowChart.tsx');
  const main = chart.slice(0, chart.indexOf('export const CERTIFICATE_SUBFLOW_PHASES'));
  assert.match(main, /id: 'e-evaluation-subflow'[^\n]*opens: \{ id: 'class-evaluation'/);
  assert.doesNotMatch(main, /id: 'e-eval'|id: 'e-feedback'|id: 'e-eval-sent'/);
  const sub = chart.slice(chart.indexOf('export const CLASS_EVALUATION_SUBFLOW_PHASES'), chart.indexOf('export const CLASS_PROCESS_PHASES'));
  assert.match(sub, /id: 'v-start'[^\n]*opens: \{ id: 'lesson-delivery'/);
  assert.match(sub, /id: 'v-send'[^\n]*Email the Class Evaluation to the trainer/);
  assert.match(sub, /id: 'v-review'[^\n]*course review/);
  assert.doesNotMatch(sub, /@tertiary/i, 'Cc addresses are data, never in the chart');
  const page = read('components/training-provider/WorkflowGuidesView.tsx');
  assert.match(page, /title: 'Class Evaluation Subflow'/);
  assert.match(page, /flowChart: 'class-evaluation-subflow'/);
  const { SOP_STOPPED_TEAM_CC } = require('../lib/staffTeams/staffTeamRule');
  assert.deepEqual(SOP_STOPPED_TEAM_CC['class-evaluation'], ['operations']);
});

test('a Direct Application run that finished with escalated applications keeps the workflow Active', () => {
  const now = new Date('2026-12-18T02:00:00Z');
  const job = (last_status: string) => ({ id: 'auto_retrieve_enrol_direct_applications', enabled: true, last_status,
    last_run_at: '2026-12-18T01:00:00Z', last_started_at: '2026-12-18T00:59:00Z' });
  const issues = sopFlowStatus({ workflowId: 'personal-invoice', runtimeEnabled: true, now,
    jobs: [job('error: Direct application automation: 10 issue(s); see Retrieve Direct Application report')] });
  assert.equal(issues.state, 'active');
  const failed = sopFlowStatus({ workflowId: 'personal-invoice', runtimeEnabled: true, now, jobs: [job('error: connect ETIMEDOUT')] });
  assert.equal(failed.state, 'stopped');
});
