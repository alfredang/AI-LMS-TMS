import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FUNDED_CLASS_EMAIL_JOBS, bccBatches, buildClassEmail, classEmailFromOffset, classGetsEmailSql, classLearnerEmailsSql, classTrainerEmailsSql, confirmedForClassEmailSql, fundedClassEmailJob,
  lateTrainerCatchUpDue, learnerEmailClassSql, welcomeStillUseful,
  isFundedCourseCode, isPlaceholderName, isStaffAddress, isTrainerEmailKind, CONFIRMATION_OF_WELCOME, confirmationWindow, nameFromEmail, needsTpgTrainerSync, parseAddressList, toGmailRaw,
} from '../lib/email/fundedClassEmailRule';

test('the two funded class emails: confirmation 7 days ahead, Welcome to TIA TMS 3 days ahead', () => {
  assert.equal(FUNDED_CLASS_EMAIL_JOBS.confirmation.daysAhead, 7);
  assert.equal(FUNDED_CLASS_EMAIL_JOBS.confirmation.templatePrefix, 'final_course_confirmation');
  assert.equal(FUNDED_CLASS_EMAIL_JOBS.welcome.daysAhead, 3);
  assert.equal(FUNDED_CLASS_EMAIL_JOBS.welcome.templatePrefix, 'courseware_attendance');
  assert.deepEqual(FUNDED_CLASS_EMAIL_JOBS.welcome.replacesTaskIds, ['auto_send_courseware_attendance']);
  assert.equal(fundedClassEmailJob('welcome')?.taskId, 'auto_send_funded_class_welcome');
  assert.equal(fundedClassEmailJob('other'), null);
});

test('only TGS course codes are funded', () => {
  assert.equal(isFundedCourseCode('TGS-2024041234'), true);
  assert.equal(isFundedCourseCode(' tgs-2026064177 '), true);
  assert.equal(isFundedCourseCode('C728'), false);
  assert.equal(isFundedCourseCode('TGS-'), false);
  assert.equal(isFundedCourseCode(null), false);
});

test('a class is confirmed for the email only with status Confirmed, a learner and a trainer', () => {
  const sql = confirmedForClassEmailSql('cr');
  assert.match(sql, /cr\.class_status = 'Confirmed'/);
  assert.match(sql, /public\.course_run_has_learners\(cr\.id, cr\.course_run_id\)/);
  assert.match(sql, /course_run_trainer/);
  assert.match(sql, /assigned_trainer_id IS NOT NULL/);
  assert.throws(() => confirmedForClassEmailSql('cr; DROP'));
});

test('learner emails come from class members, SSG enrolments and requests, never the trainers', () => {
  const sql = classLearnerEmailsSql();
  assert.match(sql, /FROM enrollment e JOIN app_user/);
  assert.match(sql, /FROM ssg_enrolments se/);
  assert.match(sql, /FROM enrolment_detail_request r/);
  assert.match(sql, /NOT IN \(SELECT email FROM trainers/);
  assert.match(sql, /'admin removed', 'withdrawn', 'cancelled'/); // classMemberSql
});

test('address lists: valid ones lowercased and unique, rejects reported', () => {
  assert.deepEqual(parseAddressList('Danny@x.com, angch@x.com; danny@x.com\nnot-an-email'), { valid: ['danny@x.com', 'angch@x.com'], invalid: ['not-an-email'] });
  assert.deepEqual(parseAddressList(''), { valid: [], invalid: [] });
  assert.deepEqual(parseAddressList(null), { valid: [], invalid: [] });
});

test('Bcc batches leave out To/Cc addresses, learners already emailed and duplicates', () => {
  const learners = ['a@x.com', 'B@x.com', 'b@x.com', 'support@co.com', 'c@x.com', 'bad', 'd@x.com'];
  assert.deepEqual(bccBatches(learners, { exclude: ['support@co.com'], alreadySent: new Set(['c@x.com']) }), [['a@x.com', 'b@x.com', 'd@x.com']]);
  assert.deepEqual(bccBatches(['a@x.com', 'b@x.com', 'c@x.com'], { batchSize: 2 }), [['a@x.com', 'b@x.com'], ['c@x.com']]);
  assert.deepEqual(bccBatches([], {}), []);
});

test('the class message: From the sending account, To support, Cc staff, learners in Bcc', () => {
  const raw = buildClassEmail({
    fromName: 'Tertiary Infotech Academy', fromEmail: 'sales@co.com', to: ['support@co.com'], cc: ['danny@co.com', 'angch@co.com'],
    bcc: ['a@x.com', 'b@x.com'], subject: 'Final Class Confirmation: Python – Day 1', html: '<p>Dear Learner,</p>',
  });
  const [head, body] = raw.split('\r\n\r\n');
  assert.match(head, /^From: "Tertiary Infotech Academy" <sales@co\.com>\r\n/);
  assert.match(head, /\r\nTo: support@co\.com\r\n/);
  assert.match(head, /\r\nCc: danny@co\.com, angch@co\.com\r\n/);
  assert.match(head, /\r\nBcc: a@x\.com, b@x\.com\r\n/);
  assert.match(head, /\r\nSubject: =\?UTF-8\?B\?/); // non-ASCII dash is encoded
  assert.equal(Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8'), '<p>Dear Learner,</p>');
  assert.doesNotMatch(toGmailRaw(raw), /[+/=]/);
});

test('no header value can inject another header', () => {
  const raw = buildClassEmail({ fromEmail: 'sales@co.com', to: ['support@co.com'], bcc: ['x@y.com\r\nBcc: evil@z.com'], subject: 'Hi\r\nBcc: evil@z.com', html: '' });
  const head = raw.split('\r\n\r\n')[0];
  assert.equal((head.match(/^Bcc:/gm) || []).length, 0); // the bad address is dropped, not split
  assert.match(head, /^Subject: Hi Bcc: evil@z\.com$/m);
});

test('calendar guests on the tenant\'s own domains are staff, not learners', () => {
  const domains = new Set(['tertiaryinfotech.com', 'tertiarycourses.com.sg']);
  assert.equal(isStaffAddress('sales@tertiarycourses.com.sg', domains), true);
  assert.equal(isStaffAddress('Danny@TertiaryInfotech.com', domains), true);
  assert.equal(isStaffAddress('learner@ite.edu.sg', domains), false);
  assert.equal(isStaffAddress('boss@gmail.com', [], ['boss@gmail.com']), true);
});

test('names: from an email when a guest has none, and placeholders give way to a typed name', () => {
  assert.equal(nameFromEmail('jane.tan_88@x.com'), 'Jane Tan');
  assert.equal(nameFromEmail('1234@x.com'), 'Learner');
  assert.equal(isPlaceholderName('', []), true);
  assert.equal(isPlaceholderName('jane@x.com', []), true);
  assert.equal(isPlaceholderName('Jane Tan', ['jane.tan@x.com']), true);
  assert.equal(isPlaceholderName('TAN JANE MEI LING', ['jane.tan@x.com']), false);
  assert.equal(isPlaceholderName('Learner', []), true);
});

test('the trainer Welcome to TIA TMS email: 3 days ahead, its own template, replaces nothing', () => {
  const job = fundedClassEmailJob('trainer_welcome');
  assert.equal(job?.taskId, 'auto_send_funded_class_trainer_welcome');
  assert.equal(job?.templatePrefix, 'trainer_welcome');
  assert.equal(job?.daysAhead, 3);
  assert.deepEqual(job?.replacesTaskIds, []);
});

test('trainer emails go only to trainers assigned on the TMS, never a TPG-only trainer', () => {
  const sql = classTrainerEmailsSql();
  assert.match(sql, /FROM course_run_trainer t/);
  assert.match(sql, /assigned_trainer_id/);
  assert.doesNotMatch(sql, /tpg_assigned_trainer/);
  assert.match(sql, /GROUP BY email/);
});

test('the trainer Class Confirmation: 7 days ahead, before the class day, its own template', () => {
  const job = fundedClassEmailJob('trainer_confirmation');
  assert.equal(job?.taskId, 'auto_send_funded_class_trainer_confirmation');
  assert.equal(job?.templatePrefix, 'trainer_confirmation');
  assert.equal(job?.daysAhead, 7);
  assert.deepEqual(job?.replacesTaskIds, []);
  assert.equal(isTrainerEmailKind('trainer_confirmation'), true);
  assert.equal(isTrainerEmailKind('trainer_welcome'), true);
  assert.equal(isTrainerEmailKind('confirmation'), false);
  // 08:00 and 10:00 SGT on 18 Dec 2026 (UTC+8).
  const early = new Date('2026-12-18T00:00:00Z');
  const tenAm = new Date('2026-12-18T02:00:00Z');
  assert.equal(classEmailFromOffset('trainer_confirmation', early), 1);
  assert.equal(classEmailFromOffset('confirmation', early), 1);
  assert.equal(classEmailFromOffset('welcome', early), 0);
  assert.equal(classEmailFromOffset('trainer_welcome', early), 0);
  // The 10 AM job no longer emails a class that started today: the welcome's latest is 9 AM.
  assert.equal(classEmailFromOffset('welcome', tenAm), 1);
  assert.equal(classEmailFromOffset('trainer_welcome', tenAm), 1);
  assert.equal(fundedClassEmailJob('toString'), null);
});

test('the confirmed trainer is pushed to TPG unless TPG already has an assigned trainer', () => {
  const assigned = ['ken@x.com'];
  assert.equal(needsTpgTrainerSync({ tpgSyncStatus: 'synced', tpgTrainerEmail: 'Ken@X.com' }, assigned), false);
  assert.equal(needsTpgTrainerSync({ tpgSyncStatus: 'synced', tpgTrainerEmail: 'old@x.com' }, assigned), true);
  assert.equal(needsTpgTrainerSync({ tpgSyncStatus: 'no_tpg_profile', tpgTrainerEmail: 'ken@x.com' }, assigned), true);
  assert.equal(needsTpgTrainerSync({ tpgSyncStatus: null, tpgTrainerEmail: null }, assigned), true);
  assert.equal(needsTpgTrainerSync({ tpgSyncStatus: 'synced', tpgTrainerEmail: null }, assigned), true);
  // No trainer assigned on the TMS: nothing to push.
  assert.equal(needsTpgTrainerSync({ tpgSyncStatus: null, tpgTrainerEmail: 'ken@x.com' }, []), false);
});

test('every funded class email Ccs the Operations team beside the template Cc, each address once (user rule, 2026-12-17)', async () => {
  const { ccWithTeams, EMAIL_TEAM_CC } = await import('../lib/staffTeams/staffTeamRule');
  const teams = { operations: [{ name: 'Ops', email: 'ops@example.com' }, { name: 'Lead', email: 'lead@example.com' }] };
  for (const job of Object.values(FUNDED_CLASS_EMAIL_JOBS)) {
    assert.deepEqual(EMAIL_TEAM_CC[job.templatePrefix], ['operations'], job.templatePrefix);
    assert.deepEqual(
      ccWithTeams(job.templatePrefix, ['lead@example.com', 'other@example.com'], teams, ['support@example.com']),
      ['lead@example.com', 'other@example.com', 'ops@example.com'],
    );
  }
  // Never Cc the person the email is addressed to.
  assert.deepEqual(ccWithTeams('final_course_confirmation', [], teams, ['ops@example.com']), ['lead@example.com']);
});

test('trainer emails print the trainer\'s own sign-in email; trainer set-up never enrols the trainer as a learner (user request, 2026-12-17)', async () => {
  const { renderConfirmationEmail } = await import('../lib/email/confirmationEmailTemplate');
  const body = '<!-- cw:if FUNDED --><p>Sign in with {TRAINER_EMAIL}</p><!-- cw:end -->';
  const r = renderConfirmationEmail('s', body, { courseCode: 'TGS-1', courseName: 'X', trainerName: 'T', trainerEmail: 'tr@example.com' });
  assert.match(r.html, /Sign in with tr@example\.com/);
  const { readFileSync } = await import('node:fs');
  const setup = readFileSync('lib/trainers/classTrainerSetup.ts', 'utf8');
  assert.doesNotMatch(setup, /INSERT\s+INTO\s+enrollment/i, 'a trainer joins the class on course_run_trainer, never as an enrolled learner');
  assert.match(setup, /INSERT INTO user_role_map \(user_id, role\) VALUES \(\$1, 'Trainer'\)/);
});

test('learner emails do not wait for a trainer; trainer emails need a Confirmed class (2026-12-18)', () => {
  const sql = learnerEmailClassSql('cr');
  assert.match(sql, /cr\.class_status IS DISTINCT FROM 'Cancelled'/);
  assert.match(sql, /public\.course_run_has_learners\(cr\.id, cr\.course_run_id\)/);
  assert.doesNotMatch(sql, /course_run_trainer|assigned_trainer/);
  assert.equal(classGetsEmailSql('welcome'), learnerEmailClassSql('cr'));
  assert.equal(classGetsEmailSql('confirmation'), learnerEmailClassSql('cr'));
  assert.equal(classGetsEmailSql('trainer_welcome'), confirmedForClassEmailSql('cr'));
  assert.equal(classGetsEmailSql('trainer_confirmation'), confirmedForClassEmailSql('cr'));
  assert.throws(() => learnerEmailClassSql('cr; DROP'));
});

test('the Welcome to TIA TMS goes at the latest at 9 AM SGT on the first class day', () => {
  assert.equal(welcomeStillUseful('2026-12-19', new Date('2026-12-18T14:00:00Z')), true);  // 18 Dec 10 PM SGT
  assert.equal(welcomeStillUseful('2026-12-19', new Date('2026-12-19T00:59:00Z')), true);  // 19 Dec 08:59 SGT
  assert.equal(welcomeStillUseful('2026-12-19', new Date('2026-12-19T01:00:00Z')), false); // 19 Dec 09:00 SGT
  assert.equal(welcomeStillUseful('2026-12-18', new Date('2026-12-19T00:00:00Z')), false);
  assert.equal(welcomeStillUseful('', new Date()), false);
});

test('a trainer who joins inside the welcome window triggers the late catch-up, until 9 AM on day one', () => {
  const now = new Date('2026-12-18T07:00:00Z'); // 18 Dec 3 PM SGT
  assert.equal(lateTrainerCatchUpDue('2026-12-19', 3, now), 'due');
  assert.equal(lateTrainerCatchUpDue('2026-12-21', 3, now), 'due');
  assert.equal(lateTrainerCatchUpDue('2026-12-22', 3, now), 'not_late');
  assert.equal(lateTrainerCatchUpDue('2026-12-18', 3, now), 'too_late');
  assert.equal(lateTrainerCatchUpDue('2026-12-19', 3, new Date('2026-12-19T00:30:00Z')), 'due');      // 08:30 SGT on the day
  assert.equal(lateTrainerCatchUpDue('2026-12-19', 3, new Date('2026-12-19T01:30:00Z')), 'too_late'); // 09:30 SGT on the day
  assert.equal(lateTrainerCatchUpDue('nope', 3, now), 'too_late');
});

test('a late joiner gets both emails, confirmation first; one job sends a confirmation on any day (2026-12-25)', () => {
  const base = { welcomeJobOn: true, welcomeDaysAhead: 3, daysAhead: 7 };
  assert.deepEqual(confirmationWindow({ mode: 'daily', ...base }), { from: 4, to: 7 });
  assert.deepEqual(confirmationWindow({ mode: 'late', ...base }), { from: 1, to: 3 }); // never on the class day
  // No welcome job: the confirmation job covers every day itself.
  assert.deepEqual(confirmationWindow({ mode: 'daily', ...base, welcomeJobOn: false }), { from: 1, to: 7 });
  // The two windows never overlap, whatever the days ahead are.
  for (const w of [1, 3, 7, 9]) {
    assert.equal(confirmationWindow({ mode: 'daily', ...base, welcomeDaysAhead: w }).from, confirmationWindow({ mode: 'late', ...base, welcomeDaysAhead: w }).to + 1);
  }
  assert.equal(CONFIRMATION_OF_WELCOME.welcome, 'confirmation');
  assert.equal(CONFIRMATION_OF_WELCOME.trainer_welcome, 'trainer_confirmation');
  const src = readFileSync('lib/email/fundedClassEmails.ts', 'utf8');
  // The confirmation step comes before the welcome's own classes are read and sent.
  assert.ok(src.indexOf('runFundedClassEmails(missedConfirmation') < src.indexOf('const runs = (await pool.query('));
  assert.match(src, /alreadySent\(FUNDED_CLASS_EMAIL_JOBS\[welcomeKind\]/); // never a confirmation after the welcome
});

test('a late trainer never makes anyone get an email twice (two emails only, 2026-12-25)', () => {
  const src = readFileSync('lib/email/fundedClassEmails.ts', 'utf8');
  assert.match(src, /runFundedClassEmails\('welcome', \{ dryRun, courseRunId: run\.id, late: true \}\)/);
  assert.doesNotMatch(src, /Updated: \$\{|catchUp:/);
});

test('the trainer confirmation is titled as the trainer\'s', () => {
  const view = readFileSync('components/training-provider/TrainerWelcomeEmailTemplateView.tsx', 'utf8');
  assert.match(view, /CONFIRMATION_SUBJECT = 'Trainer Class Confirmation: /);
});
