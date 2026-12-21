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
  assert.deepEqual(da.sort(), ['da_cancellation_finance', 'da_enrolment_result', 'da_escalation_alert', 'da_flow_stopped', 'da_invoice_finance', 'da_invoice_learner', 'da_swda_form_request']);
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

// User rule, 2026-12-16: a cancelled Direct Application's invoices are cancelled in QuickBooks and Finance is told.
test('a cancelled application: Finance is told which invoices were cancelled and which were kept', async () => {
  const rule = await import('../lib/directApplicationCancelFinanceRule');
  const before = { application_id: 'APP-1', invoice_id: '101', invoice_doc_number: 'INV-9', grant_invoice_id: '102', sfc_invoice_id: 'manual' };
  const kept = rule.daCancelledInvoices(before, { main: 'main: a payment is applied', grant: null, sfc: null });
  assert.deepEqual(kept.map((i) => [i.kind, i.cancelled, i.reason]), [['main', false, 'a payment is applied'], ['grant', true, null]]);
  assert.equal(rule.daCancelFinanceSummary(kept), '1 invoice cancelled, 1 invoice NOT cancelled, Finance to check');
  const done = rule.daCancelledInvoices({ ...before, grant_invoice_id: null }, { main: null, grant: null, sfc: null });
  assert.equal(rule.daCancelFinanceSummary(done), '1 invoice cancelled in QuickBooks');
  // A retry with the same outcome is the same alert; a changed outcome is a new one.
  assert.equal(rule.daCancelFinanceKey('APP-1', kept), rule.daCancelFinanceKey('APP-1', kept));
  assert.notEqual(rule.daCancelFinanceKey('APP-1', kept), rule.daCancelFinanceKey('APP-1', done));
  // An application with no invoice gives Finance nothing to read.
  assert.deepEqual(rule.daCancelledInvoices({ application_id: 'APP-2' }, { main: null, grant: null, sfc: null }), []);
  const html = rule.daCancelFinanceItemsHtml(kept);
  assert.ok(html.includes('Not cancelled: a payment is applied') && html.includes('INV-9'));
  // Recipients are data, never code.
  assert.equal(DEFAULT_ORDER_EMAIL_TEMPLATES.da_cancellation_finance.to, '');
  const fs = await import('node:fs');
  assert.match(fs.readFileSync('lib/services/daInvoiceCleanup.ts', 'utf8'), /alertFinanceOfDaCancellation\(/);
  assert.doesNotMatch(fs.readFileSync('lib/directApplicationCancelFinance.ts', 'utf8'), /@tertiaryinfotech/);
});

// User rules, 2026-12-16: Finance and Operations teams live in Company Setting; the SWDA form email copies both.
test('staff teams: members are data, and the SWDA form email copies the Finance and Operations teams', async () => {
  const rule = await import('../lib/staffTeams/staffTeamRule');
  const clean = rule.normaliseStaffTeamMembers([
    { name: ' Ann  Lee ', email: 'ANN@x.sg' }, { name: 'Dup', email: 'ann@x.sg' }, { name: '', email: '' }, { name: 'Bad', email: 'not-an-email' },
  ]);
  assert.deepEqual(clean.members, [{ name: 'Ann Lee', email: 'ann@x.sg' }]);
  assert.equal(clean.errors.length, 1);
  assert.deepEqual(rule.EMAIL_TEAM_CC.da_swda_form_request, ['finance', 'operations']);
  const teams = { finance: [{ name: 'F', email: 'fin@x.sg' }, { name: 'L', email: 'learner@x.sg' }], operations: [{ name: 'O', email: 'ops@x.sg' }, { name: 'F2', email: 'fin@x.sg' }] };
  // Template Cc first, then the teams; each address once; never the learner the email is addressed to.
  assert.deepEqual(rule.ccWithTeams('da_swda_form_request', ['Boss@x.sg'], teams, ['Learner@x.sg']), ['boss@x.sg', 'fin@x.sg', 'ops@x.sg']);
  assert.deepEqual(rule.ccWithTeams('swda_form_request', ['boss@x.sg'], teams), ['boss@x.sg']);
  assert.equal(rule.EMAIL_TEAM_TO_FALLBACK.da_cancellation_finance, 'finance');
  const fs = await import('node:fs');
  for (const f of ['lib/staffTeams/staffTeamRule.ts', 'lib/staffTeams/staffTeams.ts', 'components/training-provider/StaffTeamsCard.tsx']) {
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /@tertiaryinfotech/, `${f} names nobody`);
  }
  assert.match(fs.readFileSync('pages/api/training-provider/staff-teams.ts', 'utf8'), /withAuth\(handler, \{ roles:/);
  // The learner is offered both ways to fill in the form.
  const body = DEFAULT_ORDER_EMAIL_TEMPLATES.da_swda_form_request.body;
  assert.ok(body.includes('Option 1') && body.includes('{FORM_QR}') && body.includes('Option 2') && body.includes('{FORM_LINK}'));
  assert.ok(body.indexOf('{FORM_QR}') < body.indexOf('Option 2'));
});

// User rules, 2026-12-16: the check covers every detail TPGateway needs; a failed enrolment reaches both teams.
test('learner details check and the SSG-refused escalation to the Finance and Operations teams', async () => {
  const id = await import('../lib/directApplicationIdentityRule');
  const full = { trainee_id: 'S1234567D', trainee_name: 'Tan', trainee_email: 't@x.sg', date_of_birth: '1990-01-01' };
  assert.deepEqual(id.daMissingEnrolmentDetails(full), { missing: [], blocks: false });
  assert.deepEqual(id.daMissingEnrolmentDetails({ ...full, date_of_birth: null }), { missing: ['date of birth'], blocks: false });
  const none = id.daMissingEnrolmentDetails({ ...full, trainee_id: ' ', date_of_birth: null });
  assert.deepEqual(none, { missing: ['NRIC / FIN / ID', 'date of birth'], blocks: true });
  assert.equal(id.daIdentityError(none.missing), 'identity: Missing NRIC / FIN / ID and date of birth for SSG enrolment');
  assert.match(id.daIdentityError(['date of birth'], 'bad request'), /^identity: Missing date of birth for SSG enrolment \(SSG refused: bad request\)$/);
  const team = await import('../lib/staffTeams/staffTeamRule');
  const teams = { finance: [{ name: 'F', email: 'fin@x.sg' }], operations: [{ name: 'O', email: 'ops@x.sg' }, { name: 'D', email: 'admin@x.sg' }] };
  assert.deepEqual(team.recipientsWithEscalationTeams(['admin@x.sg', 'cc@x.sg'], ['missing_id', 'enrolment_refused'], teams), ['admin@x.sg', 'cc@x.sg', 'ops@x.sg', 'fin@x.sg']);
  assert.deepEqual(team.recipientsWithEscalationTeams(['admin@x.sg'], ['missing_id'], teams), ['admin@x.sg', 'ops@x.sg']);
});

// User rule, 2026-12-16: the claim ID that arrives after the invoice goes onto the QuickBooks invoice, adding only.
test('claim ID on an issued invoice: one line added to the SkillsFuture line, every line kept, nothing reworded', async () => {
  const r = await import('../lib/directApplicationInvoiceIdsRule');
  const course = { Id: '1', Amount: 900, Description: 'Course Name: X' };
  const grant = { Id: '2', Amount: -630, Description: 'Less: funding\nGrant Ref #: 1. G-1' };
  const sfc = { Id: '3', Amount: -270, Description: 'SkillsFuture Credit Usage/Claim\nApplication ID: CA-2612-000001\n' };
  const plan = r.invoiceLinesWithClaimId([course, grant, sfc], ' CL-99 ');
  assert.equal(plan.result, 'updated');
  const lines = (plan as { lines: typeof sfc[] }).lines;
  assert.equal(lines.length, 3, 'a sparse update replaces every line, so all three are sent');
  assert.deepEqual([lines[0], lines[1]], [course, grant]);
  assert.equal(lines[2].Description, 'SkillsFuture Credit Usage/Claim\nApplication ID: CA-2612-000001\nSkillsFuture Claim ID: CL-99');
  assert.equal(lines[2].Amount, -270);
  assert.deepEqual(r.invoiceLinesWithClaimId(lines, 'CL-99'), { result: 'already' });
  assert.deepEqual(r.invoiceLinesWithClaimId([course, grant], 'CL-99'), { result: 'no_sfc_line' });
  assert.deepEqual(r.invoiceLinesWithClaimId([course, sfc, sfc], 'CL-99'), { result: 'no_sfc_line' });
  assert.equal(r.daInvoiceIdSyncDone('updated', 1), true);
  assert.equal(r.daInvoiceIdSyncDone('failed', 2), false);
  assert.equal(r.daInvoiceIdSyncDone('failed', r.DA_INVOICE_ID_SYNC_MAX_ATTEMPTS), true);
  const fs = await import('node:fs');
  const job = fs.readFileSync('lib/directApplicationAutomation.ts', 'utf8');
  assert.ok(job.indexOf('syncDaInvoiceClaimIds') > 0 && job.indexOf('syncDaInvoiceClaimIds') < job.indexOf('escalateDirectApplications({ reports'));
  assert.match(fs.readFileSync('lib/directApplicationInvoiceIds.ts', 'utf8'), /if \(!settings\.daInvoiceIdSyncEnabled && !dryRun\) return summary;/);
});
