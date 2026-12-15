import test from 'node:test';
import assert from 'node:assert/strict';
import { daFlowAlertKey, daFlowStatus } from '../lib/directApplicationFlowStatusRule';
import { daPaymentState } from '../lib/directApplicationPayment';
import { buildDaEscalationEmail } from '../lib/directApplicationEscalationRule';
import { DEFAULT_ORDER_EMAIL_TEMPLATES, ORDER_EMAIL_GROUP, ORDER_EMAIL_REQUIRED_VARIABLE, renderOrderEmail } from '../lib/orderIntake/orderIntakeRule';

const now = new Date('2026-12-16T05:00:00Z'); // 1 PM SGT
const run = (status: string, hoursAgo: number, errors: { step: string; message: string }[] = []) => {
  const at = new Date(now.getTime() - hoursAgo * 3_600_000).toISOString();
  return { status, started_at: at, completed_at: status === 'running' ? null : at, errors };
};
const on = { configuredEnabled: true, runtimeEnabled: true, now };

test('Inactive: the job is off, or no scheduler runs here', () => {
  assert.equal(daFlowStatus({ ...on, configuredEnabled: false, latest: run('completed', 1) }).state, 'inactive');
  const s = daFlowStatus({ ...on, runtimeEnabled: false, latest: run('failed', 1) });
  assert.equal(s.state, 'inactive');
  assert.equal(s.reason, 'scheduler_off');
});

test('Active: the last run finished, with or without items for an admin', () => {
  assert.equal(daFlowStatus({ ...on, latest: run('completed', 1) }).label, 'Active');
  const s = daFlowStatus({ ...on, latest: run('completed_with_errors', 1, [{ step: 'cancellation', message: 'x' }]) });
  assert.equal(s.state, 'active');
  assert.match(s.detail, /decision point/);
  assert.equal(daFlowStatus({ ...on, latest: null }).state, 'active');
});

test('Stopped: failed run, TPGateway not read, hung run, or no run for over a day', () => {
  assert.equal(daFlowStatus({ ...on, latest: run('failed', 1, [{ step: 'enrol', message: 'boom' }]) }).reason, 'run_failed');
  const fetch = daFlowStatus({ ...on, latest: run('completed_with_errors', 1, [{ step: 'fetch', message: 'certificate expired' }]) });
  assert.equal(fetch.reason, 'tpgateway_not_read');
  assert.match(fetch.detail, /certificate expired/);
  assert.equal(daFlowStatus({ ...on, latest: run('running', 2) }).reason, 'run_hung');
  assert.equal(daFlowStatus({ ...on, latest: run('running', 0.2), lastFinishedAt: run('completed', 3).started_at }).state, 'active');
  assert.equal(daFlowStatus({ ...on, latest: run('completed', 30) }).reason, 'no_recent_run');
  // The overnight gap (6 PM to 9 AM) is not a stop.
  assert.equal(daFlowStatus({ ...on, latest: run('completed', 15) }).state, 'active');
  // An interrupted run (a deploy) is not a stop while a run finished recently.
  assert.equal(daFlowStatus({ ...on, latest: run('interrupted', 1), lastFinishedAt: run('completed', 4).started_at }).state, 'active');
});

test('one alert key per cause', () => {
  const a = daFlowStatus({ ...on, latest: run('failed', 1) });
  const b = daFlowStatus({ ...on, latest: run('running', 2) });
  assert.notEqual(daFlowAlertKey(a), daFlowAlertKey(b));
});

test('payment: TPGateway wording to paid / pending / unknown', () => {
  assert.equal(daPaymentState('Paid'), 'paid');
  assert.equal(daPaymentState(' pending '), 'pending');
  assert.equal(daPaymentState('Pending Payment'), 'pending');
  assert.equal(daPaymentState(''), 'unknown');
  assert.equal(daPaymentState(null), 'unknown');
});

test('every Direct Application email is a template with its required variable', () => {
  const da = Object.entries(ORDER_EMAIL_GROUP).filter(([, g]) => g === 'da').map(([k]) => k);
  assert.deepEqual(da.sort(), ['da_escalation_alert', 'da_flow_stopped', 'da_swda_form_request']);
  for (const key of da as (keyof typeof DEFAULT_ORDER_EMAIL_TEMPLATES)[]) {
    const required = ORDER_EMAIL_REQUIRED_VARIABLE[key]!;
    assert.ok(DEFAULT_ORDER_EMAIL_TEMPLATES[key].body.includes(`{${required.name}}`), key);
  }
  const mail = renderOrderEmail(DEFAULT_ORDER_EMAIL_TEMPLATES.da_flow_stopped, { REASON: 'a <b> reason', LAST_RUN: 'x', FLOW_LINK: 'https://x/y', SITE_LINK: '', COMPANY_NAME: '' });
  assert.match(mail.html, /a &lt;b&gt; reason/);
});

test('escalation email follows a saved template', () => {
  const mail = buildDaEscalationEmail({
    items: [{ kind: 'fetch_failed', detail: 'certificate expired' }],
    template: { subject: 'DA: {OPEN_COUNT} open', body: '<p>Custom intro</p>{ITEMS}' },
  })!;
  assert.equal(mail.subject, 'DA: 1 open');
  assert.match(mail.html, /Custom intro/);
  assert.match(mail.html, /TPGateway could not be read/);
});
