import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { STOP_NOTES, applyStop, buildExecution, daRunSteps, executionJobs, settleSteps, stopKindOf, type ExecutionStep } from '../lib/sop/workflowExecutionRule';
import { SOP_FLOW_JOBS } from '../lib/sop/sopFlowStatusRule';

// User request, 2026-12-22: "allow user to stop any processing flow. The status will then change to Stopped".
// A stop halts the work, not only the label: every piece of code that moves a record on by itself asks first.
const src = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8');
const START = '2026-12-21T01:00:00Z';
const STOP = { at: '2026-12-21T03:00:00Z', by: 'Ann Tan' };
const exec = (kind: 'run' | 'item', steps: ExecutionStep[], finishedAt?: string) =>
  buildExecution({ id: 'x', title: 'CA-1', trigger: 't', kind, startedAt: START, finishedAt, steps });

test('a stopped application is Stopped at the step it was on, with who and when; done steps stay done', () => {
  const e = applyStop(exec('item', settleSteps([{ name: 'Enrol', done: true }, { name: 'Trainer', detail: 'Being invited' }, { name: 'Invoice' }])), STOP);
  assert.equal(e.status, 'stopped');
  assert.deepEqual(e.steps.map((s) => s.status), ['completed', 'stopped', 'waiting']);
  assert.equal(e.steps[1].detail, 'Stopped by Ann Tan.\nBeing invited');
  assert.equal(e.finishedAt, '2026-12-21T03:00:00.000Z');
  assert.equal(e.durationMs, 2 * 3600_000);
});

test('a stopped record that fails later stays Stopped; one that is finished shows Completed', () => {
  const failed = applyStop(exec('item', settleSteps([{ name: 'Enrol', done: true }, { name: 'Trainer', failed: 'No trainer' }])), STOP);
  assert.equal(failed.status, 'stopped');
  assert.equal(failed.steps[1].status, 'stopped');
  assert.equal(applyStop(exec('item', settleSteps([{ name: 'Enrol', done: true }])), STOP).status, 'completed');
});

test('a job run: Stopped at once, still Stopped once it ended early, but its own result when it finished first', () => {
  const running = applyStop(exec('run', [{ name: 'Job started', status: 'completed' }, { name: 'Send', status: 'processing' }]), STOP);
  assert.equal(running.status, 'stopped');
  assert.match(running.steps[1].detail!, /ends after the item it is on/);
  const done: ExecutionStep[] = [{ name: 'Job started', status: 'completed' }, { name: 'Send', status: 'completed', detail: '3 sent' }];
  const early = applyStop(exec('run', done, '2026-12-21T03:00:20Z'), { ...STOP, honouredAt: '2026-12-21T03:00:10Z' });
  assert.equal(early.status, 'stopped');
  assert.equal(early.steps[1].detail, '3 sent', 'what it did is still shown');
  assert.equal(early.steps[2].status, 'stopped');
  assert.equal(early.finishedAt, '2026-12-21T03:00:20.000Z');
  assert.equal(applyStop(exec('run', done, '2026-12-21T03:00:20Z'), STOP).status, 'completed');
});

test('every kind of record says what Stop and Resume do', () => {
  assert.equal(stopKindOf('order:1'), 'order');
  assert.equal(stopKindOf('run:da:1'), 'run');
  assert.equal(stopKindOf('rec:payroll:1'), 'rec');
  assert.equal(stopKindOf(undefined), 'rec');
  for (const [kind, note] of Object.entries(STOP_NOTES)) { assert.ok(note.stop, kind); if (kind !== 'run') assert.ok(note.resume, kind); }
});

test('the code that moves a record on asks whether it is stopped', () => {
  const guards: Record<string, RegExp[]> = {
    'lib/autoEnrolDirectApplications.ts': [/isStopped\(`da:\$\{appId\}`\)/, /runStopRequested\(\)/],
    'lib/directApplicationAutomation.ts': [/notStoppedSql\(`'da:' \|\| da\.id::text`\)/, /importComplete = false; break;/, /if \(recent\.stopped\)/],
    'lib/directApplicationInvoiceEmail.ts': [/notStoppedSql\(`'da:'/],
    'lib/directApplicationInvoiceIds.ts': [/notStoppedSql\(`'da:'/],
    'lib/directApplicationIdentityRequest.ts': [/notStoppedSql\(`'da:'/],
    'lib/orderIntake/orderIntake.ts': [/isStopped\(`order:\$\{row\.id\}`\)/, /isStopped\(`order:\$\{intakeId\}`\)/, /notStoppedSql\(`'order:'/],
    'lib/orderIntake/orderInvoice.ts': [/notStoppedSql\(`'order:'/],
    'lib/orderIntake/storefrontEnrolled.ts': [/notStoppedSql\(`'order:'/],
    'lib/orderIntake/companySubmission.ts': [/isStopped\(`order:/, /notStoppedSql\(companyStopKeySql/],
    'lib/orderIntake/sfecClaimSubmission.ts': [/isStopped\(`order:/],
    'lib/autoEnrolCompanyApplications.ts': [/isStopped\(row\.order_intake_id/, /withoutStoppedCompanyApplications\(uniqueIds\)/],
    'pages/api/external/auto-resume-company-applications.ts': [/notStoppedSql\(companyStopKeySql/, /withoutStoppedCompanyApplications/],
    'lib/learner/enrolDetailRequestOnTpg.ts': [/isStopped\(`form:/],
    'pages/api/external/reschedule-request.ts': [/classChangeStopped\(record\(\)\)[\s\S]{0,120}pending: true/],
    'pages/api/external/withdrawal-request.ts': [/classChangeStopped\(record\)/],
    'lib/feedback/storefrontReview.ts': [/isStopped\(`feedback:/, /notStoppedSql\(feedbackStopKeySql/],
    'pages/api/external/auto-send-class-evaluation.ts': [/notStoppedSql\(feedbackStopKeySql/],
    'lib/enrolment/learnerCancellation.ts': [/notStoppedSql\(`'notice:'/],
    'lib/certificates/certificateRequests.ts': [/isStopped\(`cert:\$\{id\}`\)/, /notStoppedSql\(`'cert:'/, /runStopRequested\(\)/],
  };
  for (const [file, patterns] of Object.entries(guards)) for (const p of patterns) assert.match(src(file), p, file);
  // The trainer flow's own switch is the stop, so the two never disagree.
  assert.match(src('lib/sop/workflowStopActions.ts'), /SET invitation_paused = \$2/);
  assert.match(src('lib/trainerInvitationSender.ts'), /if \(classRow\.invitation_paused\)/);
});

test('every job of a workflow that works through a list can be stopped between two items', () => {
  const loops: Record<string, string> = {
    auto_send_funded_class_confirmation: 'lib/email/fundedClassEmails.ts', auto_send_funded_class_trainer_confirmation: 'lib/email/fundedClassEmails.ts',
    auto_send_funded_class_welcome: 'lib/email/fundedClassEmails.ts', auto_send_funded_class_trainer_welcome: 'lib/email/fundedClassEmails.ts',
    auto_create_trainer_folders: 'pages/api/external/auto-create-assessment-records.ts',
    sync_ssg_attendance_live: 'pages/api/external/auto-sync-attendance.ts', auto_sync_attendance: 'pages/api/external/auto-sync-attendance.ts',
    attendance_tally_followup: 'lib/attendance/attendanceTallyFollowup.ts', sync_attendance_sheets: 'pages/api/external/sync-attendance-sheets.ts',
    asr_signature_check: 'lib/assessment/asrSignatureCheck.ts',
    save_class_recordings: 'lib/google-drive/classRecordings.ts',
    auto_send_class_evaluation: 'pages/api/external/auto-send-class-evaluation.ts', auto_send_asr_to_assessor: 'pages/api/external/auto-send-asr-to-assessor.ts',
    auto_create_certificates: 'pages/api/external/auto-create-certificates.ts', auto_send_trainer_invitations: 'pages/api/external/auto-send-trainer-invitations.ts',
    auto_remind_trainer_invitations: 'pages/api/external/auto-remind-trainer-invitations.ts', expire_trainer_invitations: 'lib/trainers/expireTrainerInvitations.ts',
    setup_class_trainers: 'lib/trainers/classTrainerSetup.ts', sync_trainer_to_tpg: 'pages/api/external/sync-trainer-to-tpg.ts',
    payroll_sanity_check: 'lib/payroll/payrollSanityCheck.ts', sync_leads_to_reach: 'lib/marketing/reachLeadSync.ts',
    auto_sanitise_data: 'lib/security/dataSanitisation.ts', check_invoice_payments: 'lib/finance/paymentReceipts.ts',
    check_invoice_due_dates: 'lib/quickbooks/invoiceDueDateCheck.ts',
    learner_cancellation_notice: 'lib/enrolment/learnerCancellation.ts',
    check_company_docs_folders: 'lib/orderIntake/companyDocsFolderCheck.ts',
    email_company_folder_documents: 'lib/orderIntake/companyFolderDocuments.ts',
  };
  const oneEmail = new Set(['daily_trainer_gap_reminder']);   // a single email: nothing to stop between
  for (const job of new Set(Object.keys(SOP_FLOW_JOBS).flatMap(executionJobs))) {
    if (oneEmail.has(job)) continue;
    assert.ok(loops[job], `${job}: say where its loop asks runStopRequested()`);
    assert.match(src(loops[job]), /await runStopRequested\(\)/, job);
  }
  assert.match(src('lib/scheduler/scheduler.ts'), /asStoppableRun\(executionId && `run:\$\{executionId\}`/);
});

test('the page never sends the records to stop, and a stop is on the tab with its filter', () => {
  const actions = src('lib/sop/workflowStopActions.ts');
  assert.match(actions, /loadExecutionsWithKeys\(workflow\)/);
  assert.match(src('lib/sop/workflowExecutions.ts'), /executions\.map\(\(\{ stopKeys, paused, \.\.\.e \}\) => e\)/);
  const panel = src('components/training-provider/WorkflowExecutionsPanel.tsx');
  assert.match(panel, /\['all', 'completed', 'processing', 'failed', 'stopped'\]/);
  assert.match(panel, /window\.confirm\(/);
  assert.match(src('database/migrations/workflow_execution_stop.sql'), /CREATE TABLE IF NOT EXISTS workflow_execution_stop/);
});

test('a stop never silences a checkpoint alert', () => {
  for (const file of ['lib/directApplicationEscalation.ts', 'lib/orderIntake/orderReviewAlert.ts']) assert.doesNotMatch(src(file), /workflowStop|notStoppedSql/, file);
  const da = src('lib/directApplicationAutomation.ts');
  assert.match(da, /if \(recent\.stopped\) \{\s*await escalate\(\[recent\]\);/);
});

test('a Direct Application pull stopped half way: the steps after the stop are Not reached, never Completed', () => {
  const steps = daRunSteps({ status: 'completed', stopped_step: 'import', fetched: 3, imported: 1, unchanged: 0 });
  const e = applyStop(exec('run', steps, '2026-12-21T03:00:20Z'), { ...STOP, honouredAt: '2026-12-21T03:00:10Z' });
  assert.deepEqual(e.steps.map((s) => s.status), ['completed', 'stopped', 'waiting', 'waiting', 'waiting']);
  assert.match(e.steps[1].detail!, /1 saved/);
});
