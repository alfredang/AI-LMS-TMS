import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_ORDER_EMAIL_TEMPLATES, ORDER_EMAIL_VARIABLES, orderLearnerPrefill, RETIRED_ORDER_INTAKE_TASK_ID, STOREFRONT_ORDER_SOURCE,
  SUPPORTING_DOCS_FOLDER_NAME, formKindFor, normaliseIncomingOrder, orderHandledHere, renderOrderEmail, safeFileName,
  splitAddresses, sponsorshipOf, supportingDocAllowed, supportingDocFolderName, toDmy, parseFormDate, validateCompanySubmission,
} from '../lib/orderIntake/orderIntakeRule';
import { calendarHasLearnersSql, STOREFRONT_ORDER_ENROLMENT_SOURCE } from '../lib/calendar/myCalendarRule';
import { SOP_FLOW_JOBS } from '../lib/sop/sopFlowStatusRule';

// User rule, 2026-12-15: a new website (ai-mms) order for a funded course is matched to its
// class, the buyer gets the SWDA form (self-sponsored) or the company form (company-sponsored,
// replacing the Excel), learners are enrolled on TPGateway (a company's after its documents
// are verified) and the form data is emailed to staff.

const read = (file: string) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('only funded (TGS) orders are handled here; C-code orders stay with the storefront', () => {
  assert.equal(orderHandledHere('TGS-2024043854'), true);
  for (const code of ['C209', 'c1063', '', null, undefined]) assert.equal(orderHandledHere(code), false, String(code));
});

test('sponsorship comes from the storefront option; anything else is unknown and gets the SWDA form', () => {
  assert.equal(sponsorshipOf('Self-Sponsored'), 'self');
  assert.equal(sponsorshipOf('Employer-Sponsored'), 'company');
  assert.equal(sponsorshipOf('Company sponsored'), 'company');
  assert.equal(sponsorshipOf(''), 'unknown');
  assert.equal(formKindFor('self'), 'swda');
  assert.equal(formKindFor('unknown'), 'swda');
  assert.equal(formKindFor('company'), 'company');
});

test('a pushed order is normalised; one without an item id or course code is refused', () => {
  const order = normaliseIncomingOrder({
    orderItemId: 9001, orderNumber: '100012345', courseCode: 'tgs-2024043854', courseTitle: 'Course', startDate: '2027-01-12',
    sponsorship: 'Employer-Sponsored', quantity: 3, buyer: { name: 'Jane Lim', email: 'JANE@Example.com ', phone: '9123 4567' },
  });
  assert.ok(order);
  assert.equal(order.orderItemId, 9001);
  assert.equal(order.sponsorship, 'company');
  assert.equal(order.quantity, 3);
  assert.equal(order.buyerEmail, 'jane@example.com');
  assert.equal(order.startDate, '2027-01-12');
  assert.equal(normaliseIncomingOrder({ orderNumber: '1', courseCode: 'TGS-1' }), null);
  assert.equal(normaliseIncomingOrder({ orderItemId: 5 }), null);
});

test('supporting documents go to "WSQ Supporting Document / <Course Run ID>_<Company Name>"', () => {
  assert.equal(SUPPORTING_DOCS_FOLDER_NAME, 'WSQ Supporting Document');
  assert.equal(supportingDocFolderName('1361797', ' Acme / Pte: Ltd '), '1361797_Acme Pte Ltd');
  assert.equal(supportingDocFolderName('1361797', ''), '1361797_Company');
  assert.equal(supportingDocFolderName(null, 'Acme', 'TGS-2026061312'), 'TGS-2026061312_Acme');
  assert.equal(safeFileName('cpf/statement:2026.pdf'), 'cpf_statement_2026.pdf');
  assert.equal(supportingDocAllowed('CPF.PDF'), true);
  assert.equal(supportingDocAllowed('payslip.jpg'), true);
  assert.equal(supportingDocAllowed('run.exe'), false);
  assert.equal(supportingDocAllowed('script.html'), false);
});

const learner = {
  fullName: 'Tan Mei Ling', identityType: 'NRIC', idType: 'Singapore Pink Identification Card', nric: 's1234567d', dateOfBirth: '01-02-1990',
  email: 'Mei@Example.com', mobile: '9123 4567', qualification: 'Diploma', fundedBefore: 'No',
};
const company = {
  companyName: 'Acme Pte Ltd', uen: '201200696w', contactName: 'Jane Lim', contactDesignation: 'HR', contactPhone: '6123 4567',
  contactEmail: 'jane@acme.com', consentTerms: true, declarationTrue: true, declarationDocuments: true, documentTypes: ['cpf_contribution'], declarationVisible: true, consentMarketing: false, plansSfec: 'no',
};

test('the company form takes many learners and cleans what was typed', () => {
  const v = validateCompanySubmission({ ...company, learners: [learner, { ...learner, nric: 'T0123456G', email: 'b@example.com' }] });
  assert.equal(v.ok, true);
  if (!v.ok) return;
  assert.equal(v.data.uen, '201200696W');
  assert.equal(v.data.learners.length, 2);
  assert.equal(v.data.learners[0].nric, 'S1234567D');
  assert.equal(v.data.learners[0].dateOfBirth, '1990-02-01');
  assert.equal(v.data.learners[0].email, 'mei@example.com');
  assert.equal(v.data.learners[0].mobile, '91234567');
  assert.equal(toDmy(v.data.learners[0].dateOfBirth), '01-02-1990');
});

test('the company form refuses missing consent, no learner, a bad NRIC and a repeated learner', () => {
  const none = validateCompanySubmission({ ...company, consentTerms: false, learners: [] });
  assert.equal(none.ok, false);
  if (!none.ok) { assert.ok(none.errors.consentTerms); assert.ok(none.errors.learners); }
  const bad = validateCompanySubmission({ ...company, learners: [{ ...learner, nric: '12345' }, learner, learner] });
  assert.equal(bad.ok, false);
  if (!bad.ok) { assert.ok(bad.errors['learners.0.nric']); assert.ok(bad.errors['learners.2.nric']); assert.equal(bad.errors['learners.1.nric'], undefined); }
  assert.equal(parseFormDate('31-02-1990'), '');
  assert.equal(parseFormDate('1990-12-31'), '1990-12-31');
});

test('recipients are data: the shipped templates carry no address and no company name', () => {
  for (const [key, template] of Object.entries(DEFAULT_ORDER_EMAIL_TEMPLATES)) {
    assert.equal(template.to, '', key);
    assert.equal(template.cc, '', key);
    assert.doesNotMatch(template.subject + template.body, /tertiary|@[a-z0-9-]+\.(com|sg)/i, key);
    // Every variable a template uses is one the settings screen lists for it.
    for (const used of (template.subject + template.body).match(/\{[A-Z_]+\}/g) || []) {
      assert.ok(ORDER_EMAIL_VARIABLES[key as keyof typeof ORDER_EMAIL_VARIABLES].includes(used.slice(1, -1)), `${key} ${used}`);
    }
  }
  assert.match(DEFAULT_ORDER_EMAIL_TEMPLATES.swda_form_request.body, /\{FORM_LINK\}/);
  assert.match(DEFAULT_ORDER_EMAIL_TEMPLATES.company_form_request.body, /\{FORM_LINK\}/);
  for (const file of ['lib/orderIntake/orderIntake.ts', 'lib/orderIntake/orderIntakeEmail.ts', 'lib/orderIntake/companySubmission.ts', 'lib/orderIntake/orderIntakeSettings.ts']) {
    assert.doesNotMatch(read(file), /[a-z0-9.]+@tertiary/i, `${file} must not hold a recipient`);
  }
});

test('emails render their variables and address lists are split and checked', () => {
  const mail = renderOrderEmail({ subject: 'Order {ORDER_NUMBER}', body: '<p>{COURSE_TITLE} {UNKNOWN}</p>' }, { ORDER_NUMBER: '100', COURSE_TITLE: 'A & B' });
  assert.equal(mail.subject, 'Order 100');
  assert.match(mail.html, /A &amp; B/);
  const list = splitAddresses('a@x.com, Name <b@x.com>; not-an-email\nc@x.com');
  assert.deepEqual(list.valid, ['a@x.com', 'b@x.com', 'c@x.com']);
  assert.deepEqual(list.invalid, ['not-an-email']);
});

// 2026-12-25: {RESULT} of the Direct Application enrolment result reached Finance with its HTML tags as text.
test('an HTML block the TMS builds is never shown as tags in an email', () => {
  const senders = [
    'lib/directApplicationCancelFinance.ts', 'lib/directApplicationIdentityRequest.ts', 'lib/directApplicationEscalationRule.ts',
    'lib/directApplicationInvoiceEmail.ts', 'lib/directApplicationEnrolmentResult.ts', 'lib/attendance/attendanceTallyFollowup.ts',
    'lib/orderIntake/orderReviewAlert.ts', 'lib/orderIntake/orderSfcProforma.ts', 'lib/orderIntake/orderInvoice.ts',
    'lib/orderIntake/orderIntakeEmail.ts', 'lib/finance/sfecInvoiceEmail.ts', 'lib/reschedule/withdrawalSfcClaim.ts',
  ];
  const found = new Set<string>();
  for (const file of senders) {
    for (const m of read(file).matchAll(/\b([A-Z][A-Z_]{2,}): (?:\w+Html\(|input\.\w*Html\b|[^,\n]*`<)/g)) found.add(m[1]);
  }
  for (const name of ['RESULT', 'SFC_STEPS', 'SFEC_STEPS', 'SCREENSHOT', 'ITEMS']) assert.ok(found.has(name), `${name} not found in the senders`);
  for (const name of found) {
    assert.equal(renderOrderEmail({ subject: '', body: `{${name}}` }, { [name]: '<b>x</b>' }).html, '<b>x</b>', `add ${name} to HTML_VARIABLES`);
  }
  // Anything a person typed is still escaped.
  assert.equal(renderOrderEmail({ subject: '', body: '{LEARNER_NAME}' }, { LEARNER_NAME: '<b>x</b>' }).html, '&lt;b&gt;x&lt;/b&gt;');
});

test('the migration file and the schema the app creates are the same SQL', () => {
  const file = read('database/migrations/order_intake.sql');
  const body = (sql: string) => sql.split('\n').filter((l) => l.trim() && !l.trim().startsWith('--')).map((l) => l.trim()).join('\n');
  // Read as text: importing the schema module would open a database connection.
  const module = read('lib/orderIntake/orderIntakeSchema.ts');
  const start = module.indexOf('ORDER_INTAKE_SCHEMA_SQL = `') + 'ORDER_INTAKE_SCHEMA_SQL = `'.length;
  const twin = module.slice(start, module.indexOf('`;', start));
  assert.ok(twin.length > 500);
  assert.equal(body(file), body(twin));
});

test('no scheduled job: the storefront posts each order; the flow is off until a tenant turns it on', () => {
  const scheduler = read('lib/scheduler/scheduler.ts');
  assert.ok(!scheduler.includes(`'${RETIRED_ORDER_INTAKE_TASK_ID}'`), 'the order flow must not be scheduled (user rule, 2026-12-17)');
  assert.equal(SOP_FLOW_JOBS['storefront-order'].length, 0);
  assert.match(read('database/migrations/order_intake.sql'), /enabled BOOLEAN NOT NULL DEFAULT FALSE/);
  assert.match(read('pages/api/external/mms-order.ts'), /withServiceAuth\(handler\)/);
});

test('a company learner is enrolled when the documents cover every learner, else after staff verify them', () => {
  const submission = read('lib/orderIntake/companySubmission.ts');
  assert.match(submission, /AWAITING_VERIFICATION = 'awaiting_verification'/);
  // Rows are created waiting; only documentsCoverEveryLearner (with the auto-enrol switch) releases them at submit.
  assert.match(submission, /coverAll && settings\.autoEnrol/);
  assert.ok(submission.indexOf('documentsCoverEveryLearner(docCheck)') < submission.indexOf('releaseCompanyLearners(applicationIds'));
  assert.doesNotMatch(submission, /processCompanyApplication\(|tpg\/enrolments/);
  // The release claims waiting rows only, then reports the result to Finance through the order flow.
  assert.match(submission, /auto_enrol_status = '\$\{AWAITING_VERIFICATION\}'/);
  assert.match(submission, /processOrderIntake\(id, \{ dryRun: false \}\)/);
  // The enrolment pipeline refuses a waiting row, whoever calls it.
  assert.match(read('lib/autoEnrolCompanyApplications.ts'), /row\.auto_enrol_status === 'awaiting_verification'/);
  const verify = read('pages/api/admin/ca-verify-and-send.ts');
  assert.ok(verify.indexOf("supporting_doc_verification_status = 'verified'") < verify.indexOf('releaseCompanyLearners([companyApplicationId]'));
  assert.match(read('lib/orderIntake/companySubmissionReview.ts'), /releaseCompanyLearners\(waiting, verifiedBy\)/);
  // The company's own folder is shared by link (user rule, 2027-01-02), in companyDocsFolder.ts and nowhere else;
  // one a former form made is emailed, never shown on the public page.
  assert.doesNotMatch(submission, /permissions\.create/);
  assert.match(submission, /url: folder\.created \? folder\.link : null/);
});

test('a website-order learner puts the class on the Admin Calendar before TPGateway has the enrolment', () => {
  assert.equal(STOREFRONT_ORDER_ENROLMENT_SOURCE, STOREFRONT_ORDER_SOURCE);
  const sql = calendarHasLearnersSql('cr');
  assert.ok(sql.includes(`cal_oe.raw_data->>'source' = '${STOREFRONT_ORDER_SOURCE}'`));
  assert.match(sql, /cal_oe\.enrolment_status::text, ''\) NOT IN \('Cancelled', 'Withdrawn', 'Admin Removed'\)/);
});

test('Google Calendar stays one way: the flow only triggers the class calendar sync and never notifies', () => {
  for (const file of ['lib/orderIntake/orderIntake.ts', 'lib/orderIntake/companySubmission.ts', 'lib/orderIntake/orderIntakeClass.ts']) {
    assert.doesNotMatch(read(file), /sendUpdates|calendar\.events\./, file);
  }
  assert.match(read('lib/orderIntake/orderIntake.ts'), /triggerClassCalendarSync\(/);
});

// User request, 2026-12-16: an order that stops at Needs attention is emailed to staff.
test('an order that stops at Needs attention is emailed to staff, each order once a day', async () => {
  const rule = await import('../lib/orderIntake/orderIntakeRule');
  const item = (id: string, reason: string | null) => ({
    id, orderNumber: `SO-${id}`, buyerName: 'Jane <Tan>', buyerEmail: 'jane@example.com', courseCode: 'TGS-2024043854',
    courseTitle: 'A course', startDate: '12 Jan 2027', sponsorship: 'self', reason, stoppedAt: null,
  });
  const open = [item('a', 'The form email could not be sent'), item('b', null)];

  assert.equal(rule.ORDER_EMAIL_GROUP.order_review_alert, 'order');
  assert.ok(rule.ORDER_EMAIL_STAFF_KEYS.includes('order_review_alert'));
  assert.equal(rule.ORDER_EMAIL_REQUIRED_VARIABLE.order_review_alert?.name, 'ITEMS');
  assert.ok(rule.DEFAULT_ORDER_EMAIL_TEMPLATES.order_review_alert.body.includes('{ITEMS}'));
  // Recipients are data: the shipped template names nobody.
  assert.equal(rule.DEFAULT_ORDER_EMAIL_TEMPLATES.order_review_alert.to, '');
  assert.equal(rule.DEFAULT_ORDER_EMAIL_TEMPLATES.order_review_alert.cc, '');

  // Once a day per order; a preview carries them all.
  assert.deepEqual(rule.orderReviewItemsToSend(open, [rule.orderReviewAlertKey('a')]).map((i) => i.id), ['b']);
  assert.equal(rule.orderReviewItemsToSend(open, [rule.orderReviewAlertKey('a')], true).length, 2);
  assert.equal(rule.orderReviewSummary(1), '1 order stopped');
  assert.equal(rule.orderReviewSummary(2), '2 orders stopped');

  const html = rule.orderReviewItemsHtml(open);
  assert.ok(html.includes('Jane &lt;Tan&gt;') && !html.includes('<Tan>'));
  assert.ok(html.includes('The form email could not be sent') && html.includes('No reason recorded'));
  const mail = rule.renderOrderEmail(rule.DEFAULT_ORDER_EMAIL_TEMPLATES.order_review_alert, {
    SUMMARY: rule.orderReviewSummary(2), OPEN_COUNT: '2', ITEMS: html, ORDERS_LINK: 'https://x/?view=orderEnrolmentEmails', SITE_LINK: 'https://x', COMPANY_NAME: '',
  });
  assert.equal(mail.subject, 'Website orders need attention: 2 orders stopped');
  assert.ok(mail.html.includes('<table') && !/\{[A-Z_]+\}/.test(mail.html));

  // The alert follows every run of the flow, and the SOP page lists it.
  assert.match(read('lib/orderIntake/orderIntake.ts'), /alertOrdersInReview\(\{ dryRun \}\)/);
  assert.match(read('lib/sop/sopEmailRule.ts'), /template: 'order_review_alert', field: 'to'/);
  assert.match(read('pages/api/external/order-review-alert.ts'), /withServiceAuth\(handler\)/);
});

test('a submitted company form reaches the Finance and Operations teams with a download-all link', async () => {
  const { formDataRecipients } = await import('../lib/staffTeams/staffTeamRule');
  const { downloadAllLinkHtml, staffEmailWithDownloadLink, supportingDocsDownloadPath } = await import('../lib/orderIntake/orderIntakeRule');
  const teams = { finance: [{ name: 'F', email: 'Fin@x.sg' }], operations: [{ name: 'O', email: 'ops@x.sg' }, { name: 'S', email: 'staff@x.sg' }] };
  // Every submitted form goes To the Finance team and Cc the Operations team (user rule, 2026-12-17);
  // the template's own lists are kept beside them, each address once.
  assert.deepEqual(formDataRecipients('Company-sponsored', ['staff@x.sg'], ['boss@x.sg'], teams),
    { to: ['fin@x.sg', 'staff@x.sg'], cc: ['boss@x.sg', 'ops@x.sg'] });
  assert.deepEqual(formDataRecipients('Company-sponsored', [], ['boss@x.sg'], teams),
    { to: ['fin@x.sg'], cc: ['boss@x.sg', 'ops@x.sg', 'staff@x.sg'] });
  // A learner's own (SWDA Personal) form reaches the same teams.
  assert.deepEqual(formDataRecipients('Self-sponsored', [], [], teams), { to: ['fin@x.sg'], cc: ['ops@x.sg', 'staff@x.sg'] });
  assert.deepEqual(formDataRecipients('Company-sponsored', [], [], {}), { to: [], cc: [] });

  const url = `https://tms.example${supportingDocsDownloadPath('11111111-2222-3333-4444-555555555555')}`;
  assert.equal(url, 'https://tms.example/supporting-documents/11111111-2222-3333-4444-555555555555');
  assert.match(downloadAllLinkHtml(url), /href="https:\/\/tms\.example\/supporting-documents\//);
  assert.match(DEFAULT_ORDER_EMAIL_TEMPLATES.staff_form_data.body, /\{DOWNLOAD_ALL_LINK\}/);
  // A template saved before the variable existed still carries the link.
  assert.match(staffEmailWithDownloadLink('<p>old</p>', '<p>old</p>', url), /supporting-documents/);
  assert.equal(staffEmailWithDownloadLink('<p>{DOWNLOAD_ALL_LINK}</p>', '<p>x</p>', url), '<p>x</p>');
  assert.equal(staffEmailWithDownloadLink('<p>old</p>', '<p>old</p>', null), '<p>old</p>');
  // The review always needs a session: the route is wrapped in withAuth and then checks access.
  const route = read('pages/api/admin/supporting-documents-zip.ts');
  assert.match(route, /export default withAuth\(handler\)/);
  assert.match(route, /if \(!access\.view\) return res\.status\(403\)/);
  assert.match(route, /if \(!access\.enrol\) return res\.status\(403\)/);
});

test('Finance and Operations can always review a company form; only an admin enrols all the learners', async () => {
  const { submissionReviewAccess, learnerEnrolState } = await import('../lib/orderIntake/orderIntakeRule');
  // A team member with any role (even Learner or Trainer only) can review and download.
  assert.deepEqual(submissionReviewAccess(['learner'], true), { view: true, enrol: false });
  assert.deepEqual(submissionReviewAccess(['trainer'], true), { view: true, enrol: false });
  assert.deepEqual(submissionReviewAccess(['finance'], false), { view: true, enrol: false });
  assert.deepEqual(submissionReviewAccess(['payroll'], true), { view: true, enrol: false });
  // Nobody else gets in.
  assert.deepEqual(submissionReviewAccess(['learner'], false), { view: false, enrol: false });
  assert.deepEqual(submissionReviewAccess(['trainer', 'payroll'], false), { view: false, enrol: false });
  // The roles that verify documents enrol.
  for (const role of ['admin', 'trainingProvider', 'developer']) assert.deepEqual(submissionReviewAccess([role], false), { view: true, enrol: true });
  assert.deepEqual(submissionReviewAccess([], false, true), { view: true, enrol: true });
  // Enrol all starts only a learner who still waits.
  const l = (autoEnrolStatus: string | null, enrolmentId: string | null = null, cancelled = false) => ({ autoEnrolStatus, enrolmentId, cancelled });
  assert.equal(learnerEnrolState(l('awaiting_verification')), 'waiting');
  assert.equal(learnerEnrolState(l('pending')), 'in_progress');
  assert.equal(learnerEnrolState(l('failed')), 'failed');
  assert.equal(learnerEnrolState(l('enroled', 'ENR-1')), 'enrolled');
  assert.equal(learnerEnrolState(l('awaiting_verification', 'ENR-1')), 'enrolled');
  assert.equal(learnerEnrolState(l('awaiting_verification', null, true)), 'cancelled');
  // The claim is one UPDATE guarded by the waiting status, so two clicks enrol nobody twice.
  assert.match(read('lib/orderIntake/companySubmissionReview.ts'), /releaseCompanyLearners\(waiting, verifiedBy\)/);
  assert.match(read('lib/orderIntake/companySubmission.ts'), /auto_enrol_status = '\$\{AWAITING_VERIFICATION\}' AND ca_cancelled_at IS NULL/);
});

test('an order posted by the storefront at placement carries the learner, course, dates, sponsorship and company', () => {
  // The shape ai-mms posts (MMD_Courses_Model_LmsOrderPush, a registration-feed receipt).
  const order = normaliseIncomingOrder({
    orderId: 9001, orderItemId: 12345, registrationNumber: '100045678', courseCode: 'TGS-2024043854',
    courseTitle: 'Agentic AI for Business', sourceStatus: 'Received', paymentStatus: 'paid',
    startDate: '2027-01-12', endDate: '2027-01-13', externalRunId: '1494051',
    person: { email: 'Learner@Example.com', name: 'Tan Ah Kow', phone: '+65 9123 4567' },
    facts: { quantity: '1.0000', courseDateLabel: '12 Jan 2027 - 13 Jan 2027', sponsorship: 'Employer-Sponsored',
      company: { name: 'Acme Pte Ltd', uen: '201912345k', contactName: 'Mary Lim', contactEmail: 'HR@acme.example' } },
  });
  assert.ok(order);
  assert.equal(order!.orderItemId, 12345);
  assert.equal(order!.orderNumber, '100045678');
  assert.equal(order!.courseCode, 'TGS-2024043854');
  assert.equal(order!.courseTitle, 'Agentic AI for Business');
  assert.equal(order!.startDate, '2027-01-12');
  assert.equal(order!.endDate, '2027-01-13');
  assert.equal(order!.externalRunId, '1494051');
  assert.equal(order!.buyerEmail, 'learner@example.com');
  assert.equal(order!.buyerName, 'Tan Ah Kow');
  assert.equal(order!.buyerPhone, '+65 9123 4567');
  assert.equal(order!.sponsorship, 'company');
  assert.equal(order!.company?.uen, '201912345K');
  assert.equal(order!.company?.contactEmail, 'hr@acme.example');
  assert.equal(order!.cancelled, false);
  assert.equal(normaliseIncomingOrder({ orderItemId: 12345, courseCode: 'TGS-2024043854', sourceStatus: 'Cancelled' })!.cancelled, true);
});

test('orderLearnerPrefill: the storefront checkout learner details, only when the Personal Form would accept them', () => {
  // S1234567D and F1234567N are computed check-letter examples, not real people.
  assert.deepEqual(orderLearnerPrefill({ learner: { nric: 's1234567d', dateOfBirth: '1985-02-03', nationality: 'Singapore Citizen', educationLevel: 'Diploma' } }),
    { nric: 'S1234567D', dateOfBirth: '1985-02-03', nationality: 'Singapore Citizen' });
  assert.deepEqual(orderLearnerPrefill({ learner: { nric: 'F1234567N', nationality: 'Foreigner' } }), { nric: 'F1234567N', nationality: 'Foreigner' });
  // SkillsFuture Credit: Yes opens the claim step; the amount said at checkout comes with it, never alone.
  assert.deepEqual(orderLearnerPrefill({ learner: { usesSfc: true, sfcAmount: 312 } }), { usesSfc: 'yes', sfcAmount: 312 });
  assert.deepEqual(orderLearnerPrefill({ learner: { usesSfc: true, sfcAmount: '200.505' } }), { usesSfc: 'yes', sfcAmount: 200.51 });
  assert.deepEqual(orderLearnerPrefill({ learner: { usesSfc: true } }), { usesSfc: 'yes' });
  for (const bad of [0, -5, 'abc', 1e9]) assert.deepEqual(orderLearnerPrefill({ learner: { usesSfc: true, sfcAmount: bad } }), { usesSfc: 'yes' });
  assert.deepEqual(orderLearnerPrefill({ learner: { usesSfc: false, sfcAmount: 312 } }), {});
  // A FIN does not fit a citizen, a bad check letter, an impossible date and an unknown nationality are dropped.
  assert.deepEqual(orderLearnerPrefill({ learner: { nric: 'F1234567N', nationality: 'Singapore Citizen' } }), { nationality: 'Singapore Citizen' });
  assert.deepEqual(orderLearnerPrefill({ learner: { nric: 'S1234567A', dateOfBirth: '1985-02-30', nationality: 'Singaporean' } }), {});
  assert.deepEqual(orderLearnerPrefill({ learner: { dateOfBirth: '2024-01-01' } }), {});
  assert.deepEqual(orderLearnerPrefill(null), {});
  assert.deepEqual(orderLearnerPrefill({ person: { email: 'a@b.co' } }), {});
});
