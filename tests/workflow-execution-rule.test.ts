import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CUT_OFF_REASON, DA_JOB, EXECUTION_JOBS, EXECUTION_STATUS_LABELS, NO_EXECUTION_RECORD, buildExecution, daRunSteps,
  executionCutOff, executionJobs, executionStatus, formatDuration, maskPersonalIds, newestFirst, settleSteps, stepsFromJobResult,
} from '../lib/sop/workflowExecutionRule';
import { SOP_FLOW_JOBS } from '../lib/sop/sopFlowStatusRule';
import { SOP_EMAILS } from '../lib/sop/sopEmailRule';
import { SOP_SIDEBAR_ITEMS } from '../lib/sop/sopSidebarItems';
import { DA_ESCALATION_ORDER } from '../lib/directApplicationEscalationRule';

// User requests, 2026-12-21: an Execution tab on every workflow, like n8n's execution log, with Start Time,
// End Time, Duration and Status (Completed / Processing / Failed); green with its steps when it worked, red
// with the step that has the issue when it did not. Each workflow page shows two tabs only: Workflow and
// Execution. Removing the other tabs removes no alert email.
const src = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8');

test('status: any failed step is Failed, an open step is Processing, otherwise Completed', () => {
  assert.deepEqual(EXECUTION_STATUS_LABELS, { completed: 'Completed', processing: 'Processing', failed: 'Failed', stopped: 'Stopped' });
  assert.equal(executionStatus([{ name: 'a', status: 'completed' }, { name: 'b', status: 'skipped' }]), 'completed');
  assert.equal(executionStatus([{ name: 'a', status: 'completed' }, { name: 'b', status: 'processing' }]), 'processing');
  assert.equal(executionStatus([{ name: 'a', status: 'completed' }, { name: 'b', status: 'waiting' }]), 'processing');
  assert.equal(executionStatus([{ name: 'a', status: 'processing' }, { name: 'b', status: 'failed' }]), 'failed');
  assert.equal(executionStatus([]), 'completed');
});

test('steps: the first open step is in progress, later ones are not reached; after a failure nothing is in progress', () => {
  const at = new Date('2026-12-21T02:00:00Z');
  const open = settleSteps([{ name: 'Enrol', done: at }, { name: 'Grant' }, { name: 'Invoice' }, { name: 'SFC', skipped: 'No SkillsFuture Credit' }]);
  assert.deepEqual(open.map((s) => s.status), ['completed', 'processing', 'waiting', 'skipped']);
  assert.equal(open[0].at, '2026-12-21T02:00:00.000Z');
  assert.equal(open[3].detail, 'No SkillsFuture Credit');
  const failed = settleSteps([{ name: 'Enrol', done: true }, { name: 'Grant', failed: 'SSG refused S1234567D' }, { name: 'Invoice' }, { name: 'Email', done: true }]);
  assert.deepEqual(failed.map((s) => s.status), ['completed', 'failed', 'waiting', 'completed']);
  assert.equal(failed[0].at, null, 'a step with no recorded time shows none, never a guess');
  assert.equal(failed[1].detail, 'SSG refused *****567D');
  assert.equal(executionStatus(failed), 'failed');
});

test('an NRIC or FIN never reaches the page', () => {
  assert.equal(maskPersonalIds('Learner S1234567D and g7654321k'), 'Learner *****567D and *****321k');
  assert.equal(maskPersonalIds('ENR-2612-076641 TGS-2023036653 run 1282189'), 'ENR-2612-076641 TGS-2023036653 run 1282189');
});

test('an execution carries Start Time, End Time and Duration', () => {
  const done = buildExecution({ id: 'x', title: 'CA-1 S1234567D', trigger: 'Schedule', kind: 'run',
    startedAt: '2026-12-21T01:00:00Z', finishedAt: '2026-12-21T01:03:07Z', steps: [{ name: 'a', status: 'completed' }] });
  assert.equal(done.status, 'completed');
  assert.equal(done.startedAt, '2026-12-21T01:00:00.000Z');
  assert.equal(done.finishedAt, '2026-12-21T01:03:07.000Z');
  assert.equal(done.durationMs, 187000);
  assert.equal(done.title, 'CA-1 *****567D');
  const running = buildExecution({ id: 'y', title: 't', trigger: 'Schedule', kind: 'item', startedAt: '2026-12-21T01:00:00Z',
    finishedAt: '2026-12-21T01:00:30Z', steps: [{ name: 'a', status: 'processing' }], now: new Date('2026-12-21T01:10:00Z') });
  assert.equal(running.finishedAt, null, 'a processing execution has no End Time yet');
  assert.equal(running.durationMs, 600000, 'and its duration runs to now');
  const noEnd = buildExecution({ id: 'z', title: 't', trigger: 'x', kind: 'item', startedAt: '2026-12-21T01:00:00Z', steps: [{ name: 'a', status: 'failed' }] });
  assert.equal(noEnd.finishedAt, null);
  assert.equal(noEnd.durationMs, null, 'no recorded end: no duration, never a guess');
  const backwards = buildExecution({ id: 'w', title: 't', trigger: 'x', kind: 'item', startedAt: '2026-12-21T02:00:00Z', finishedAt: '2026-12-21T01:00:00Z', steps: [] });
  assert.equal(backwards.finishedAt, null);
  assert.equal(buildExecution({ id: 'v', title: 't', trigger: 'x', kind: 'item', startedAt: null, steps: [] }).durationMs, null);
});

test('duration in words', () => {
  assert.equal(formatDuration(null), '');
  assert.equal(formatDuration(850), '850 ms');
  assert.equal(formatDuration(0), 'under 1 s');
  assert.equal(formatDuration(42_000), '42 s');
  assert.equal(formatDuration(187_000), '3 min 7 s');
  assert.equal(formatDuration(180_000), '3 min');
  assert.equal(formatDuration(5 * 3600_000 + 12 * 60_000), '5 h 12 min');
  assert.equal(formatDuration(24 * 3600_000), '1 day');
  assert.equal(formatDuration(52 * 3600_000), '2 days 4 h');
});

test('a job run: its counters when it worked, the failing items in red when it did not', () => {
  const ok = stepsFromJobResult('Send certificates', { summary: { sent: 12, skipped: 3, days: 7 }, errors: [] });
  assert.deepEqual(ok.map((s) => s.status), ['completed', 'completed']);
  assert.equal(ok[1].detail, '12 sent · 3 skipped');
  const partly = stepsFromJobResult('Send certificates', { sent: 2, errors: [{ courseRunId: '1282189', message: 'No template' }],
    results: [{ id: 'a', success: false, error: 'S1234567D not found' }, { id: 'b', success: true }] });
  assert.deepEqual(partly.map((s) => s.name), ['Job started', 'Send certificates', 'Items that need attention']);
  assert.equal(partly[2].status, 'failed');
  assert.match(partly[2].detail!, /1282189: No template/);
  assert.match(partly[2].detail!, /a: \*\*\*\*\*567D not found/);
  assert.equal(executionStatus(partly), 'failed');
  const thrown = stepsFromJobResult('Send certificates', null, 'timeout exceeded when trying to connect');
  assert.deepEqual(thrown.map((s) => s.status), ['completed', 'failed']);
  assert.equal(thrown[1].detail, 'timeout exceeded when trying to connect');
  assert.equal(stepsFromJobResult('Job', { message: 'Nothing to do' })[1].detail, 'Nothing to do');
  assert.equal(stepsFromJobResult('Job', { failed: 2 })[2].detail, '2 item(s) failed');
  assert.equal(stepsFromJobResult('Job', undefined)[1].detail, 'Finished');
});

test('a Direct Application run names the step that had the issue', () => {
  const clean = daRunSteps({ status: 'completed', fetched: 3, imported: 2, unchanged: 1, attempted: 2, enrolled: 2, already_enrolled: 0, cancelled: 0, errors: [] });
  assert.deepEqual(clean.map((s) => s.name), ['Read TPGateway', 'Save the applications', 'Follow cancellations', 'Enrol, grant, class and invoices', 'Every learner on the calendars']);
  assert.ok(clean.every((s) => s.status === 'completed'));
  assert.equal(clean[3].detail, '2 enrolled of 2 tried, 0 already enrolled');
  const bad = daRunSteps({ status: 'completed_with_errors', errors: [
    { step: 'calendar', applicationId: 'CA-2612-002663', message: 'The learner is not on the class\'s Google Calendar event yet.' },
    { step: 'qbo', applicationId: 'CA-2612-000912', message: 'QuickBooks item missing' }] });
  assert.deepEqual(bad.map((s) => s.status), ['completed', 'completed', 'completed', 'failed', 'failed']);
  assert.match(bad[4].detail!, /^CA-2612-002663: The learner is not on/);
  assert.match(bad[3].detail!, /CA-2612-000912: QuickBooks item missing/, 'a pipeline step the list does not name belongs to the enrolment step');
  const running = daRunSteps({ status: 'running' });
  assert.deepEqual(running.map((s) => s.status), ['processing', 'waiting', 'waiting', 'waiting', 'waiting']);
  assert.equal(daRunSteps({ status: 'interrupted' })[0].status, 'failed');
  assert.equal(daRunSteps({ status: 'failed', errors: [{ step: 'enrol', message: 'boom' }] })[0].status, 'completed');
});

test('a run that never reported its end is Failed, not Processing for ever', () => {
  const now = new Date('2026-12-21T05:00:00Z');
  assert.equal(executionCutOff('2026-12-21T01:00:00Z', null, now), true);
  assert.equal(executionCutOff('2026-12-21T04:30:00Z', null, now), false);
  assert.equal(executionCutOff('2026-12-21T01:00:00Z', '2026-12-21T01:05:00Z', now), false);
  assert.equal(executionCutOff(null, null, now), false);
  assert.match(CUT_OFF_REASON, /never reported its end/);
});

test('newest execution first', () => {
  const e = (id: string, startedAt: string | null) => buildExecution({ id, title: id, trigger: 't', kind: 'run', startedAt, steps: [] });
  assert.deepEqual([e('a', '2026-12-20T01:00:00Z'), e('b', null), e('c', '2026-12-21T01:00:00Z')].sort(newestFirst).map((x) => x.id), ['c', 'a', 'b']);
});

test('every workflow in the sidebar has executions to show: a record source, a job, or a stated reason', () => {
  const loader = src('lib/sop/workflowExecutions.ts');
  const map = loader.slice(loader.indexOf('export const EXECUTION_SOURCES'), loader.indexOf('};', loader.indexOf('export const EXECUTION_SOURCES')));
  const sources = new Set([...map.matchAll(/(?:'([a-z-]+)'|\b([a-z]+)): \[/g)].map((m) => m[1] || m[2]));
  const ids = Object.values(SOP_SIDEBAR_ITEMS).flat().map((i) => i.id);
  assert.ok(ids.length >= 25);
  for (const id of ids) {
    assert.ok(sources.has(id) || executionJobs(id).length > 0 || NO_EXECUTION_RECORD[id], `${id}: no execution source`);
  }
  for (const id of Object.keys(NO_EXECUTION_RECORD)) assert.ok(!sources.has(id) && !executionJobs(id).length, `${id} has records: drop its "no record" note`);
  // The Direct Application pull keeps its own run record, so the generic recorder leaves it alone.
  assert.ok(Object.values(SOP_FLOW_JOBS).some((jobs) => jobs.includes(DA_JOB)));
  assert.ok(!EXECUTION_JOBS.has(DA_JOB));
  assert.match(loader, /FROM da_automation_run/);
  assert.ok(sources.has('direct-application'));
  assert.match(loader, /withoutDb|workflow_execution/);
});

test('the Scheduler records the start and the end of every run, scheduled or manual', () => {
  const code = src('lib/scheduler/scheduler.ts');
  const run = code.slice(code.indexOf('const executionId = await startWorkflowExecution(task, trigger)'));
  assert.ok(run.length > 0, 'executeTask records the start');
  assert.match(run, /await finishWorkflowExecution\(executionId, task\.name, data\);/);
  assert.match(run, /await finishWorkflowExecution\(executionId, task\.name, data, errorMsg\);/);
  assert.match(code, /trigger: 'schedule' \| 'manual' = 'schedule'|trigger = 'schedule'/);
  assert.match(code, /'manual'\)/);
  const log = src('lib/sop/workflowExecutionLog.ts');
  assert.match(log, /CREATE TABLE IF NOT EXISTS workflow_execution/);
  assert.match(log, /EXECUTION_JOBS\.has\(/, 'only jobs that belong to a workflow are recorded');
  assert.match(log, /catch/, 'a record that cannot be kept never stops the job');
  assert.match(src('database/migrations/workflow_execution.sql'), /CREATE TABLE IF NOT EXISTS workflow_execution/);
});

test('the executions API is for staff and knows only the listed workflows', () => {
  const api = src('pages/api/admin/workflow-executions.ts');
  assert.match(api, /export default withAuth\(handler, \{ roles: \['admin', 'developer', 'trainingProvider', 'finance'\] \}\);/);
  assert.match(api, /new Set\(Object\.values\(SOP_SIDEBAR_ITEMS\)\.flat\(\)\.map\(\(i\) => i\.id\)\)/);
  assert.match(api, /req\.method !== 'GET' && req\.method !== 'POST'/);
});

test('the Execution tab lists Status, Start Time, End Time and Duration, and names the step with the issue', () => {
  const panel = src('components/training-provider/WorkflowExecutionsPanel.tsx');
  assert.match(panel, /<th>Status<\/th><th>Execution<\/th><th>Start Time<\/th><th>End Time<\/th><th>Duration<\/th><th>Steps<\/th>/);
  assert.match(panel, /Issue at: \{bad\.map\(\(s\) => s\.name\)\.join\(', '\)\}/);
  assert.match(panel, /All steps done/);
  assert.match(panel, /text-danger/);
  assert.match(panel, /text-success/);
  assert.match(panel, /Asia\/Singapore/);
});

test('a workflow page has two tabs only, Workflow and Execution', () => {
  const page = src('components/training-provider/WorkflowGuidesView.tsx');
  assert.match(page, /useState<'flow' \| 'execution'>\('flow'\)/);
  assert.match(page, /\[\['flow', 'Workflow'\], \['execution', 'Execution'\]\] as const/);
  assert.match(page, /sopTab === 'execution' && <WorkflowExecutionsPanel workflowId=\{workflow\.id\} \/>/);
  assert.doesNotMatch(page, /SopEmailsPanel|ApiEndpointsPanel|DbTablesPanel|EmailTemplatesPanel/);
  assert.doesNotMatch(page, /\['alerts'|\['api'|\['db'|\['templates'/);
  const da = src('components/training-provider/DirectApplicationFlowChart.tsx');
  assert.doesNotMatch(da, /role="tab"/, 'the Direct Application chart has no tabs of its own');
  assert.doesNotMatch(da, /useState<'flow' \| 'alerts'/);
});

test('removing the tabs removed no alert: every checkpoint and every workflow email is still defined and sent', () => {
  assert.equal(DA_ESCALATION_ORDER.length, 14);
  for (const id of ['storefront-order', 'trainer-invitation', 'lesson-delivery', 'certificate', 'personal-invoice']) {
    assert.ok((SOP_EMAILS[id] || []).length > 0, `${id}: emails still listed`);
  }
  const alert = src('lib/directApplicationEscalation.ts');
  assert.match(alert, /recipientsWithEscalationTeams\(/);
  assert.match(src('lib/staffTeams/staffTeamRule.ts'), /export const ESCALATION_ALWAYS_CC: StaffTeamId\[\] = \['operations'\];/);
  // The escalation still runs after every scheduled Direct Application run.
  assert.match(src('lib/directApplicationAutomation.ts') + src('lib/scheduler/scheduler.ts'), /escalateDirectApplications/);
  // The chart still draws each checkpoint.
  const da = src('components/training-provider/DirectApplicationFlowChart.tsx');
  for (const kind of ['missing_id', 'enrolment_refused', 'grant_missing', 'class_missing', 'not_on_calendar', 'trainer_missing', 'meet_missing',
    'cohost_missing', 'claim_id_waiting', 'later_step_failed', 'invoice_not_emailed']) assert.ok(da.includes(kind), `chart draws ${kind}`);
});
