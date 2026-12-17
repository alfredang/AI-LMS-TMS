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
  assert.deepEqual(rows[1].to.addresses, ['one@x.sg']);
  assert.deepEqual(rows[1].cc.addresses, ['two@x.sg', 'three@x.sg']);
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
    job('auto_create_certificates'), job('auto_send_funded_class_welcome', { enabled: false, last_status: 'error: old' })] });
  assert.equal(mixed.state, 'active');
});

test('a run started over 60 minutes ago and not finished is Stopped; a fresh one is Active', () => {
  const hung = job('auto_generate_proforma_invoices', { last_started_at: '2026-12-16T02:30:00Z', last_run_at: '2026-12-16T02:00:00Z' });
  assert.equal(sopFlowStatus({ workflowId: 'proforma-invoice', jobs: [hung], runtimeEnabled: true, now }).reason, 'job_hung');
  const fresh = job('auto_generate_proforma_invoices', { last_started_at: '2026-12-16T03:55:00Z', last_run_at: '2026-12-16T03:50:00Z' });
  assert.equal(sopFlowStatus({ workflowId: 'proforma-invoice', jobs: [fresh], runtimeEnabled: true, now }).state, 'active');
});

test('Class Info Agentic Workflow: the trainer emails take the whole Scheduler CC list, else the company column (2026-12-17)', async () => {
  const { sopEmailRows } = await import('../lib/sop/sopEmailRule');
  const facts = { provider: { feedback_email_cc: 'fb@example.com', email_user: 'box@example.com' }, templates: {}, env: {},
    scheduler: { auto_send_class_evaluation: 'a@example.com, t@example.com' } };
  const rows = sopEmailRows('class-processes', facts);
  assert.deepEqual(rows.find((r) => r.name === 'Class Evaluation (trainer)')?.cc.addresses, ['a@example.com', 't@example.com']);
  assert.deepEqual(rows.find((r) => r.name === 'Assessment Summary Records (trainer)')?.cc.addresses, ['box@example.com']);
});
