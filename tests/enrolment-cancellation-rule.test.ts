import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  cancellationItemsHtml, cancellationSummary, cancellationWarnings, ENROLMENT_CANCELLATION_SCHEMA_SQL, grantSteps, invoiceStep, noInvoiceStep, sfcSteps,
} from '../lib/enrolment/enrolmentCancellationRule';
import { cancelCompany, cancelEach, cancelOne } from '../lib/enrolment/cancelUpcomingClient';
import { DEFAULT_ORDER_EMAIL_TEMPLATES, ORDER_EMAIL_REQUIRED_VARIABLE, ORDER_EMAIL_STAFF_KEYS, ORDER_EMAIL_VARIABLES } from '../lib/orderIntake/orderIntakeRule';
import { EMAIL_TEAM_TO_FALLBACK, ccWithTeams } from '../lib/staffTeams/staffTeamRule';
import { SOP_EMAILS } from '../lib/sop/sopEmailRule';
import { SOP_FLOW_JOBS } from '../lib/sop/sopFlowStatusRule';

// User request, 2026-12-25: cancelling an enrolment also cancels its claim, grant and invoices and tells Finance.
const KEY = 'enrolment_cancelled_finance';

test('the email goes To Finance, Cc Operations, and uses only its own variables', () => {
  assert.equal(EMAIL_TEAM_TO_FALLBACK[KEY], 'finance');
  const teams = { finance: [{ name: 'F', email: 'f@x.sg' }], operations: [{ name: 'O', email: 'o@x.sg' }] };
  assert.deepEqual(ccWithTeams(KEY, [], teams, ['f@x.sg']), ['o@x.sg']);
  assert.ok(ORDER_EMAIL_STAFF_KEYS.includes(KEY));
  assert.equal(ORDER_EMAIL_REQUIRED_VARIABLE[KEY]?.name, 'ITEMS');
  const t = DEFAULT_ORDER_EMAIL_TEMPLATES[KEY];
  assert.equal(`${t.to}${t.cc}`, '');
  for (const [, v] of `${t.subject}${t.body}`.matchAll(/\{([A-Z_]+)\}/g)) assert.ok(ORDER_EMAIL_VARIABLES[KEY].includes(v), v);
  for (const v of ['COURSE_TITLE', 'COURSE_RUN_ID', 'COURSE_DATES', 'CLASS_VENUE', 'LEARNER_NAME']) assert.ok(t.body.includes(`{${v}}`), v);
});

test('what could not be cancelled is left for Finance and said plainly', () => {
  const steps = [
    invoiceStep({ kind: 'net', id: '1', docNumber: 'TC1' }, null),
    invoiceStep({ kind: 'sfc', id: '2', docNumber: 'SFC-1' }, 'a payment is applied to it.'),
    ...grantSteps([{ id: 'GRN-1', status: 'Cancelled' }, { id: 'GRN-2', status: 'Grant Processing' }], null),
    ...sfcSteps(null), noInvoiceStep(),
  ];
  assert.deepEqual(steps.map((s) => s.result), ['done', 'check', 'done', 'check', 'none', 'none']);
  assert.equal(cancellationSummary(steps), '2 items for Finance to check');
  assert.equal(cancellationWarnings(steps).length, 2);
  assert.equal(cancellationSummary(steps.filter((s) => s.result !== 'check')), 'everything cancelled');
  assert.ok(!cancellationItemsHtml([invoiceStep({ kind: 'net', id: null, docNumber: '<b>' }, null)]).includes('<b>'));
});

test('several learners are cancelled one by one, each through the route that emails Finance once', async () => {
  const calls: string[] = [];
  const post = async (url: string, body: any) => {
    calls.push(`${url.split('/').pop()}:${body.enrollmentId || body.applicationIds}`);
    if (body.enrollmentId === 'b') return { success: false, code: 'LEARNER_ATTENDED', error: 'attended' };
    if (body.applicationIds) return { success: true, warnings: [], results: [{ id: 'app', cancelled: true, steps: [] }] };
    if (body.enrollmentId === 'c') return { success: false, code: 'NOT_UPCOMING', error: 'already cancelled' };
    return { success: true, tpgateway: 't', calendar: 'c', email: 'Emailed to f@x.sg.', warnings: [] };
  };
  const done: Record<string, string> = {};
  await cancelEach(['a', 'b', 'd'], { post, onStart: () => undefined, onDone: (id, o) => { done[id] = o.state; }, shouldStop: () => false });
  assert.deepEqual({ ...done } as Record<string, string>, { a: 'cancelled', b: 'attended', d: 'cancelled' });
  assert.deepEqual(calls, ['cancel-upcoming-enrolment:a', 'cancel-upcoming-enrolment:b', 'cancel-upcoming-enrolment:d']);
  await cancelCompany(post, [{ id: 'c', applicationId: 'app' }], (id, o) => { done[id] = o.state; });
  assert.equal(done.c, 'cancelled');
  assert.equal((await cancelOne(async () => { throw new Error('x'); }, 'a')).state, 'failed');
});

test('claim, invoices and grant are settled after TPGateway, the class and Google Calendar', () => {
  const src = readFileSync('lib/enrolment/cancelUpcomingEnrolment.ts', 'utf8');
  const body = src.slice(src.indexOf('export async function'));
  const order = ['prepareCancellation(', 'cancelEnrolmentWithCleanup(', "SET enrolment_status = 'Admin Removed'", 'patchRunAttendee(', 'finishCancellation('].map((s) => body.indexOf(s));
  assert.ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), order.join());
  assert.match(readFileSync('pages/api/admin/ca-delete.ts', 'utf8'), /finishCancellation\(/);
  // The learner is sent nothing.
  assert.match(readFileSync('lib/enrolment/enrolmentCancellation.ts', 'utf8'), /notifyLearner: false/);
});

test('the workflow is registered, and the migration is the twin of the code', () => {
  assert.deepEqual(SOP_FLOW_JOBS['enrolment-cancellation'], []);
  assert.equal((SOP_EMAILS['enrolment-cancellation'][0].to as any).template, KEY);
  const squash = (s: string) => s.replace(/--.*$/gm, '').replace(/\s+/g, ' ').trim();
  assert.ok(squash(readFileSync('database/migrations/enrolment_cancellation.sql', 'utf8')).includes(squash(ENROLMENT_CANCELLATION_SCHEMA_SQL)));
});
