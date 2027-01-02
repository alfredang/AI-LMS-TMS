import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DEFAULT_ORDER_EMAIL_TEMPLATES, ORDER_EMAIL_STAFF_KEYS, renderOrderEmail } from '../lib/orderIntake/orderIntakeRule';
import {
  LEARNER_CANCELLATION_JOB, LEARNER_CANCELLATION_SCHEMA_SQL, courseLinkHtml, datesHtml, findCancellations, isOldNews, learnerItemsHtml, suggestDates, tpgAnswer, usableEmails, type ClassPerson,
} from '../lib/enrolment/learnerCancellationRule';
import type { CancelStep } from '../lib/enrolment/enrolmentCancellationRule';
import { SOP_FLOW_JOBS } from '../lib/sop/sopFlowStatusRule';
import { SOP_SIDEBAR_CATEGORIES } from '../lib/sop/sopSidebarItems';
import { emptyClassCandidatesSql } from '../lib/class/emptyClassRule';
import { ccWithTeams } from '../lib/staffTeams/staffTeamRule';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const TODAY = '2027-01-10';
const person = (o: Partial<ClassPerson> = {}): ClassPerson => ({
  source: 'enrollment', rowId: 'e1', userId: 'u1', runUuid: 'run-a', runId: '1000001', courseId: 'course-1', startDate: '2027-02-01', classStatus: 'Confirmed',
  tpgRunCancelled: false, name: 'Test Learner', emails: ['learner@example.com'], nric: 'S0000001I', ref: 'ENR-2701-000001', status: 'Confirmed', ...o,
});

test('a class cancelled in the TMS, and one cancelled on TPGateway, tell the learner', () => {
  const [tms] = findCancellations([person({ classStatus: 'Cancelled' })], TODAY);
  assert.deepEqual([tms.cause, tms.where, tms.ref], ['class', 'TMS', 'ENR-2701-000001']);
  const [tpg] = findCancellations([person({ tpgRunCancelled: true })], TODAY);
  assert.deepEqual([tpg.cause, tpg.where], ['class', 'TPGateway']);
});

test('an enrolment cancelled in the TMS, and one cancelled on TPGateway, tell the learner', () => {
  const [tms] = findCancellations([person({ status: 'Admin Removed' })], TODAY);
  assert.deepEqual([tms.cause, tms.where], ['enrolment', 'TMS']);
  const [tpg] = findCancellations([person({ status: 'Cancelled' }), person({ source: 'ssg', rowId: 's1', userId: null, status: 'Cancelled' })], TODAY);
  assert.deepEqual([tpg.cause, tpg.where], ['enrolment', 'TPGateway']);
});

test('nobody is told who is still enrolled, moved to another class of the course, or whose class has ended', () => {
  assert.equal(findCancellations([person()], TODAY).length, 0);
  assert.equal(findCancellations([person({ status: 'Cancelled' }), person({ rowId: 'e2', ref: 'ENR-2701-000002' })], TODAY).length, 0, 'enrolled again');
  assert.equal(findCancellations([person({ classStatus: 'Cancelled' }), person({ rowId: 'e2', runUuid: 'run-b', startDate: '2027-03-01' })], TODAY).length, 0, 'moved');
  assert.equal(findCancellations([person({ status: 'Cancelled', startDate: '2027-01-08', endDate: '2027-01-09' })], TODAY).length, 0, 'ended');
  assert.equal(findCancellations([person({ status: 'Cancelled', startDate: '2027-01-09', endDate: '2027-01-12' })], TODAY).length, 1, 'withdrawn on day 2');
  assert.equal(findCancellations([person({ status: 'Cancelled' }), person({ rowId: 'e2', runUuid: 'run-b', courseId: 'course-2' })], TODAY).length, 1, 'another course does not count');
});

test('colleagues who share an address are two people, and one learner is told once', () => {
  const shared = ['hr@example.com'];
  const list = findCancellations([
    person({ classStatus: 'Cancelled', emails: shared }), person({ classStatus: 'Cancelled', source: 'ssg', rowId: 's1', userId: null, emails: shared }),
    person({ classStatus: 'Cancelled', rowId: 'e2', userId: 'u2', name: 'Other Learner', nric: 'S0000002G', ref: 'ENR-2701-000002', emails: shared }),
  ], TODAY);
  assert.equal(list.length, 2);
});

test('what was cancelled before the workflow watched is never emailed', () => {
  const now = new Date('2027-01-10T04:00:00Z');
  assert.equal(isOldNews(null, now), true, 'first run');
  assert.equal(isOldNews('2027-01-01T04:00:00Z', now), true, 'after a long break');
  const last = '2027-01-10T03:45:00Z';
  assert.equal(isOldNews(last, now, { changedAt: '2027-01-10T03:50:00Z', cause: 'enrolment', where: 'TMS' }), false);
  assert.equal(isOldNews(last, now, { changedAt: '2026-12-01T00:00:00Z', cause: 'enrolment', where: 'TMS' }), true);
});

test('only an enrolment TPGateway lists as cancelled counts as cancelled there', () => {
  const learner = { nric: 'S0000001I', ref: 'ENR-2701-000001' };
  const row = (ref: string, status: string) => ({ ref, nric: 'S0000001I', status });
  assert.equal(tpgAnswer(null, learner).state, 'unknown');
  assert.equal(tpgAnswer([], learner).state, 'unknown', 'not listed is not cancelled');
  assert.equal(tpgAnswer([row('ENR-2701-000001', 'Confirmed')], learner).state, 'live');
  assert.equal(tpgAnswer([row('ENR-2701-000001', 'Cancelled')], learner).state, 'cancelled');
  assert.equal(tpgAnswer([row('ENR-2701-000001', 'Cancelled'), row('ENR-2701-000009', 'Confirmed')], learner).state, 'again');
  assert.equal(tpgAnswer([], { nric: null, ref: null }).state, 'none');
});

test('the suggested dates are open, later, and never the cancelled one', () => {
  const s = (start: string, full = false) => ({ raw: null, start, end: start, full });
  const dates = suggestDates({ today: TODAY, cancelledStart: '2027-02-01', cancelledStarts: ['2027-02-15'],
    schedules: [s('2027-01-05'), s('2027-02-01'), s('2027-02-15'), s('2027-03-01', true), s('2027-03-08'), s('2027-03-08'), s('2027-02-22')] });
  assert.deepEqual(dates.map((d) => d.start), ['2027-02-22', '2027-03-08']);
});

const step = (o: Partial<CancelStep>): CancelStep => ({ key: 'tpg', label: 'TPGateway enrolment', ref: null, result: 'done', detail: '', ...o });
test('the email apologises, names what was cancelled, and gives the dates and the course link', () => {
  const t = DEFAULT_ORDER_EMAIL_TEMPLATES.learner_cancellation;
  const mail = renderOrderEmail(t, {
    LEARNER_NAME: 'Test Learner', WHAT_CANCELLED: 'your enrolment', COURSE_TITLE: 'A & B', COURSE_CODE: 'TGS-1', COURSE_RUN_ID: '1000001', COURSE_DATES: '1 Feb 2027', ENROLMENT_ID: 'ENR-2701-000001',
    COMPANY_NAME: 'Co', COMPANY_EMAIL: 'a@example.com', COMPANY_PHONE: '1',
    CANCELLED_ITEMS: learnerItemsHtml([
      step({ ref: 'ENR-2701-000001' }), step({ key: 'sfc', label: 'SkillsFuture Credit claim', ref: '2005000001' }),
      step({ key: 'invoice', label: 'Net fee invoice', ref: 'TC27-0110-000001' }), step({ key: 'invoice', label: 'Grant invoice', ref: 'GRN-PAID', result: 'check' }),
    ], { runId: '1000001', cause: 'enrolment' }),
    NEW_DATES: datesHtml([{ raw: null, start: '2027-03-08', end: '2027-03-08' }]), COURSE_LINK: courseLinkHtml('https://example.com/course.html'),
  });
  assert.match(mail.html, /cancelled due to unforeseen circumstances/);
  assert.match(mail.html, /sincerely apologise/);
  for (const v of ['ENR-2701-000001', '2005000001', 'TC27-0110-000001', '8 Mar 2027', 'href="https://example.com/course.html"']) assert.ok(mail.html.includes(v), v);
  assert.ok(!mail.html.includes('GRN-PAID'), 'an invoice that was kept is not called cancelled');
  assert.ok(!/\{[A-Z_]+\}/.test(mail.html + mail.subject), 'every variable is filled');
  assert.ok(!ORDER_EMAIL_STAFF_KEYS.includes('learner_cancellation'), 'it goes To the learner');
  assert.deepEqual(usableEmails(['X@Example.com', 'x@example.com', 'bad']), ['x@example.com']);
});

test('the Cc list is the template\'s and the Operations team, each once', () => {
  const cc = ccWithTeams('learner_cancellation', ['a@example.com', 'ops@example.com'], { operations: [{ name: 'Ops', email: 'ops@example.com' }, { name: 'Ops 2', email: 'ops2@example.com' }] } as any, ['learner@example.com']);
  assert.deepEqual(cc, ['a@example.com', 'ops@example.com', 'ops2@example.com']);
});

test('an emptied class is cancelled before the email, and an enrolment alone gets the withdrawal email', () => {
  const src = read('lib/enrolment/learnerCancellation.ts');
  assert.ok(src.indexOf('await cancelClassIfEmpty(') < src.indexOf("status: 'sending'"));
  assert.match(src, /found\.cause === 'class' \? KEY : 'learner_withdrawal'/);
  assert.match(src, /cause: row\.cause/);
  assert.match(read('lib/reschedule/withdrawalFollowUp.ts'), /cancelClassIfEmpty\(found\.runUuid\)/);
  assert.match(emptyClassCandidatesSql(true, 'false', true), /cr\.id::text = \$1/);
  assert.doesNotMatch(emptyClassCandidatesSql(true), /\$1/);
});

test('the runner: Cc list first, clean-up before the email, never without dates, never twice, no class status', () => {
  const src = read('lib/enrolment/learnerCancellation.ts');
  const run = src.slice(src.indexOf('export async function runLearnerCancellations'));
  assert.ok(run.indexOf('Cc list of the learner cancellation email is empty') < run.indexOf('readTpgateway('));
  const one = src.slice(src.indexOf('async function processOne'), src.indexOf('/* ---------- One run'));
  const order = ['websiteRequest(', 'presentSessionsOnRun(', 'tpgAnswer(', 'cleanUpCancelledEnrolment(', 'findNewDates(', "status: 'sending'", 'sendViaGmailOAuth('].map((s) => one.indexOf(s));
  assert.ok(order.every((n, i) => n > 0 && (!i || n > order[i - 1])), String(order));
  assert.match(one, /if \(!dates\.dates\.length\) return \{ status: 'held'/);
  assert.match(one, /if \(!dates\.link\) return \{ status: 'held'/);
  assert.doesNotMatch(src, /SET\s+class_status|cancelEnrolmentByRef|cancelEnrolmentForLearnerOnRun/);
  assert.match(src, /dryRun = options\.dryRun !== false/);
  assert.match(src, /notStoppedSql/);
});

test('listed under Enrollment & Grant, run by its job, and its migration is the same SQL', () => {
  const admin = SOP_SIDEBAR_CATEGORIES.find((c) => c.id === 'admin')!;
  assert.ok(JSON.stringify(admin).includes('learner-cancellation') || read('lib/sop/sopSidebarItems.ts').includes("id: 'learner-cancellation'"));
  assert.deepEqual(SOP_FLOW_JOBS['learner-cancellation'], [LEARNER_CANCELLATION_JOB]);
  assert.ok(read('database/migrations/learner_cancellation.sql').includes(LEARNER_CANCELLATION_SCHEMA_SQL.trim()));
  const job = read('lib/scheduler/scheduler.ts').split(`id: '${LEARNER_CANCELLATION_JOB}'`)[1].slice(0, 1800);
  assert.match(job, /default_enabled: false/);
});

test('every screen that takes a learner off a class asks first', () => {
  const admin = read('components/admin/ClassManagementViews.tsx');
  assert.doesNotMatch(admin, /onClick=\{\(\) => handleUnassign\(/);
  assert.match(admin, /const confirmUnassign = [\s\S]{0,300}window\.confirm\([\s\S]{0,500}handleUnassign\(learner, run\)/);
  assert.match(read('components/trainer/TrainerAttendanceDashboard.tsx'), /handleDeleteLearnerFromClass = async \(\) => \{[\s\S]{0,500}window\.confirm\([\s\S]{0,400}remove-learner-from-class/);
});

test('a learner moved to a later class is not told, although records still name the cancelled one', () => {
  const base = { userId: null, courseId: 'c', tpgRunCancelled: false, emails: ['a@b.com'], nric: 'S1234567D', name: 'Tan A', ref: 'ENR-1' };
  const old = { ...base, runUuid: 'old', runId: '1', startDate: '2027-01-20', classStatus: 'Cancelled' };
  const later = { ...base, runUuid: 'new', runId: '2', startDate: '2027-01-30', classStatus: 'Confirmed' };
  assert.deepEqual(findCancellations([
    { ...old, source: 'application', rowId: '1', status: 'Confirmed' },
    { ...later, source: 'enrollment', rowId: '2', status: 'Enrolled' },
  ], '2027-01-02'), []);
});

test('cancelling a Direct Application on the screen also cancels its SSG record, so the class can be seen as empty', () => {
  const source = readFileSync('pages/api/admin/cancel-da-applications.ts', 'utf8');
  assert.match(source, /UPDATE ssg_enrolment_record SET status = 'Cancelled'[\s\S]{0,120}WHERE enrolment_reference = ANY/);
});
