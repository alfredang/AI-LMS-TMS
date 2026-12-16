import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DA_ID_FORM_MAX_SENDS, DA_ID_FORM_REMINDER_HOURS, DA_ID_FORM_TOKEN_RE, daIdFormDue, daIdFormEscalationNote,
  daIdFormLink, daIdFormQrHtml, daIdFormQrUrl,
} from '../lib/directApplicationIdentityRule';
import { DEFAULT_ORDER_EMAIL_TEMPLATES, ORDER_EMAIL_VARIABLES, renderOrderEmail } from '../lib/orderIntake/orderIntakeRule';
import { daAutoImportClassAllowed } from '../lib/directApplicationClass';

const read = (p: string) => readFileSync(p, 'utf8');
const now = new Date('2026-12-16T04:00:00Z');
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

test('one email, then one reminder after two days, then the admin', () => {
  assert.equal(daIdFormDue(0, null, now), 'first');
  assert.equal(daIdFormDue(1, hoursAgo(1), now), 'waiting_for_reminder');
  assert.equal(daIdFormDue(1, hoursAgo(DA_ID_FORM_REMINDER_HOURS + 1), now), 'reminder');
  assert.equal(daIdFormDue(DA_ID_FORM_MAX_SENDS, hoursAgo(500), now), 'max_sent');
  assert.equal(DA_ID_FORM_MAX_SENDS, 2);
});

test('the link opens the class SWDA form with the application token, and the QR is drawn for that token', () => {
  const token = 'A'.repeat(43);
  assert.ok(DA_ID_FORM_TOKEN_RE.test(token));
  assert.ok(!DA_ID_FORM_TOKEN_RE.test('short'));
  const link = daIdFormLink('https://tms.example.com/', '11111111-2222-3333-4444-555555555555', token);
  assert.equal(link, `https://tms.example.com/enrol/11111111-2222-3333-4444-555555555555?da=${token}`);
  assert.equal(daIdFormQrUrl('https://tms.example.com', token), `https://tms.example.com/api/public/da-form-qr?t=${token}`);
  const html = daIdFormQrHtml(link, daIdFormQrUrl('https://tms.example.com', token));
  assert.match(html, /<img src="https:\/\/tms\.example\.com\/api\/public\/da-form-qr/);
  assert.match(html, /href="https:\/\/tms\.example\.com\/enrol\//);
});

test('the shipped email carries the link and the QR code, and asks for the grant details', () => {
  const t = DEFAULT_ORDER_EMAIL_TEMPLATES.da_swda_form_request;
  assert.match(t.body, /\{FORM_LINK\}/);
  assert.match(t.body, /\{FORM_QR\}/);
  for (const word of ['NRIC/FIN', 'date of birth', 'nationality']) assert.ok(t.body.includes(word), word);
  for (const used of `${t.subject} ${t.body}`.match(/\{[A-Z_]+\}/g) ?? []) {
    assert.ok(ORDER_EMAIL_VARIABLES.da_swda_form_request.includes(used.slice(1, -1)), used);
  }
  const mail = renderOrderEmail(t, { LEARNER_NAME: '<b>Tan</b>', COURSE_TITLE: 'Course', COURSE_CODE: 'TGS-1', COURSE_DATES: '1 Jan', FORM_LINK: 'https://x/enrol/1?da=t&a=1', FORM_QR: '<img src="q">', COMPANY_PHONE: '6', COMPANY_NAME: 'Co' });
  assert.ok(mail.html.includes('<img src="q">'), 'the QR block is HTML, not escaped');
  assert.ok(mail.html.includes('&lt;b&gt;Tan'), 'a learner name is escaped');
});

test('the admin alert says whether the learner was asked', () => {
  assert.match(daIdFormEscalationNote(1, '2026-12-16T01:00:00Z'), /emailed to the learner on 16 Dec 2026/);
  assert.match(daIdFormEscalationNote(2, '2026-12-18T01:00:00Z'), /2 times/);
  assert.match(daIdFormEscalationNote(0, null), /not emailed yet/);
});

test('wiring: sent after the job and before the escalation, only for an application with no ID; the form resumes the pipeline', () => {
  const job = read('lib/directApplicationAutomation.ts');
  assert.ok(job.indexOf('sendDaIdentityForms') > 0 && job.indexOf('sendDaIdentityForms') < job.indexOf('escalateDirectApplications({ reports'));
  const sender = read('lib/directApplicationIdentityRequest.ts');
  assert.match(sender, /auto_enrol_status = 'pending_identity'/);
  assert.match(sender, /settings\.daIdFormEnabled/);
  assert.match(sender, /processDirectApplication\(daId/);
  assert.match(sender, /SET trainee_id = COALESCE\(NULLIF\(TRIM\(trainee_id\), ''\), \$2\)/, 'an ID staff entered is never overwritten');
  assert.match(read('pages/api/public/enrolment-request.ts'), /onDaIdentityFormSubmitted/);
  assert.match(read('pages/api/public/da-form-qr.ts'), /daIdFormLinkForToken/);
});

test('a missing class is created from TPGateway by its course run ID before the learner joins', () => {
  assert.equal(daAutoImportClassAllowed({} as NodeJS.ProcessEnv), true);
  assert.equal(daAutoImportClassAllowed({ DA_AUTO_IMPORT_CLASS: 'false' } as unknown as NodeJS.ProcessEnv), false);
  const pipeline = read('lib/autoEnrolDirectApplications.ts');
  const at = pipeline.indexOf('ensureDaClassInTms(String(row.course_run_id');
  assert.ok(at > 0 && at < pipeline.indexOf('await createNativeEnrolmentForPipeline(appId);', at), 'class first, then the learner');
  assert.match(read('lib/directApplicationClass.ts'), /\/api\/admin\/import-course-run/);
  const chart = read('components/training-provider/DirectApplicationFlowChart.tsx');
  assert.match(chart, /Class created from TPGateway/);
  assert.match(chart, /SWDA form emailed to the learner/);
});
