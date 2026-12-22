import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { cancelledWithClassSql, employerFromSsgRecord, rescheduleSummary, runNotReadyOnTpg, shouldCancelOldClass, shouldReEnrol, traineeFromSsgRecord, refusedAsDoubleEnrolment } from '../lib/reschedule/rescheduleRequestRule';
import { calendarHasLearnersSql, RESCHEDULE_WAITING_SOURCE } from '../lib/calendar/myCalendarRule';

// User request 2026-12-20 (Class Reschedule workflow): an old class with no learner left is
// cancelled; the new class with no trainer starts Trainer Assignment.

test('an emptied old class is cancelled; one with learners, already cancelled or ended is left alone', () => {
  assert.equal(shouldCancelOldClass({ hasLearners: false, classStatus: 'Confirmed', ended: false }), true);
  assert.equal(shouldCancelOldClass({ hasLearners: false, classStatus: null, ended: false }), true);
  assert.equal(shouldCancelOldClass({ hasLearners: true, classStatus: 'Confirmed', ended: false }), false);
  assert.equal(shouldCancelOldClass({ hasLearners: false, classStatus: ' cancelled ', ended: false }), false);
  assert.equal(shouldCancelOldClass({ hasLearners: false, classStatus: 'Pending', ended: true }), false);
});

const base = { currentRunId: 'R1', targetRunId: 'R2', alreadyMoved: false, calendarSynced: true,
  targetHasTrainer: true, oldClassHasLearners: true, oldClassCancelled: false };

test('the summary says what was done', () => {
  assert.equal(rescheduleSummary(base), 'Moved from class R1 to R2 in the LMS.');
  const full = rescheduleSummary({ ...base, targetHasTrainer: false, trainerInvite: 'sent', oldClassHasLearners: false,
    oldClassCancelled: true, oldClassCalendar: 'removed 2' });
  assert.match(full, /no trainer: Trainer Assignment \(sent\)/);
  assert.match(full, /Old class R1 had no learner left and was cancelled; calendar events removed 2\./);
});

test('a repeated request reads as already moved, and a calendar miss is said', () => {
  assert.match(rescheduleSummary({ ...base, alreadyMoved: true }), /^Already in class R2/);
  assert.match(rescheduleSummary({ ...base, calendarSynced: false }), /Google Calendar guests not updated yet/);
});

test('an enrolment TPGateway refuses to move is made again on the new course run (user rule 2026-12-21)', () => {
  assert.equal(shouldReEnrol('error'), true);
  for (const s of ['synced', 'skipped_no_enrolment_id', 'not_found', 'blocked_attended', null, undefined]) assert.equal(shouldReEnrol(s), false, String(s));
  const base = { currentRunId: 'R1', targetRunId: 'R2', alreadyMoved: false, calendarSynced: true, targetHasTrainer: true, oldClassHasLearners: true, oldClassCancelled: false };
  assert.match(rescheduleSummary({ ...base, reEnrolNote: 'A new enrolment ENR-2 was made.' }), /^Moved from class R1 to R2 in the LMS\. A new enrolment ENR-2 was made\./);

  const src = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');
  // The new enrolment is made before the old one is cancelled, and the cancel is guarded.
  const whole = src('../lib/reschedule/reEnrolOnNewRun.ts');
  const re = whole.slice(whole.indexOf('export async function reEnrolOnNewRun('));
  assert.ok(re.indexOf('pushEnrolmentToSsgForLearner(') < re.indexOf('cancelEnrolmentByRef('), 'new enrolment first');
  assert.ok(re.indexOf('guardAttendedLearner(') < re.indexOf('cancelEnrolmentByRef('), 'attended guard before the cancel');
  assert.match(re, /enrolment_id = \$2, updated_at = NOW\(\) WHERE id = \$3/, 'a refused new enrolment puts the learner back');
  assert.match(src('../pages/api/external/reschedule-request.ts'), /reEnrolIfRefused: true/);
  assert.match(src('../components/training-provider/sharedSubflowPhases.ts'), /Enrolment cannot be moved: new enrolment created on the new course run/);
});

test('the employer of the old enrolment is carried to the new one only when complete', () => {
  const employer = { uen: '201200696W', contact: { fullName: 'Jo Tan', emailAddress: 'jo@example.com', contactNumber: { countryCode: '65', phoneNumber: '9123 4567' } } };
  assert.deepEqual(employerFromSsgRecord({ employer }), { uen: '201200696W', contactName: 'Jo Tan', contactEmail: 'jo@example.com', contactNumber: '91234567' });
  assert.deepEqual(employerFromSsgRecord({ trainee: { employer } })?.uen, '201200696W');
  assert.equal(employerFromSsgRecord({ employer: { uen: '201200696W' } }), null);
  assert.equal(employerFromSsgRecord(null), null);
});

test('a class cancelled together with the enrolment is not a dead end: a new enrolment is made (user request 2026-12-21)', () => {
  const sql = cancelledWithClassSql();
  assert.match(sql, /e\.enrolment_status, ''\)\) = 'cancelled' AND LOWER\(COALESCE\(cr\.class_status::text, ''\)\) = 'cancelled'/);
  assert.throws(() => cancelledWithClassSql('e; drop'));
  const src = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');
  const whole = src('../lib/reschedule/reEnrolOnNewRun.ts');
  const again = whole.slice(whole.indexOf('export async function enrolAgainAfterClassCancelled('), whole.indexOf('export async function reEnrolOnNewRun('));
  assert.doesNotMatch(again, /cancelEnrolmentByRef/, 'nothing left to cancel');
  assert.match(again, /if \(madeNow\) await pool\.query\(`DELETE FROM enrollment WHERE id = \$1`, \[madeNow\]\)/, 'a refused enrolment takes away only the place made now');
  assert.match(again, /await placeEnrolled\(placeId, made\.enrolmentRef\)/);
  assert.match(whole.slice(whole.indexOf('async function placeEnrolled(')), /upsertSsgEnrolmentFromLocalEnrollment\(newRef\)/, 'the new class reaches the calendars');
  assert.match(src('../lib/reschedule/rescheduleTarget.ts'), /if \(rows\.length === 0\) rows = await classes\(cancelledWithClassSql\(\)\)/);
  assert.match(src('../pages/api/external/reschedule-request.ts'), /checkLmsReadiness\(rr, query, \{ reEnrolIfRefused: true \}\)/);
  assert.match(src('../components/training-provider/sharedSubflowPhases.ts'), /Class and enrolment were cancelled: new enrolment created/);
});

test('a course run published minutes ago is waited for, not failed', () => {
  assert.equal(runNotReadyOnTpg('TGS-407 - Course run not found'), true);
  assert.equal(runNotReadyOnTpg('TGS-403 - Please verify the particulars; TGS-407 - Course run not found'), true);
  assert.equal(runNotReadyOnTpg('Enrolment cannot be created prior to the enrolment start date'), true);
  for (const m of ['Invalid Employer UEN', 'TGS-403 - Please verify the particulars', '', null, undefined]) assert.equal(runNotReadyOnTpg(m), false, String(m));
  const route = readFileSync(new URL('../pages/api/external/reschedule-request.ts', import.meta.url), 'utf8');
  assert.ok(route.indexOf('if (result.pending)') > 0 && route.indexOf('if (result.pending)') < route.indexOf('if (result.error &&'), 'pending is answered before failed');
});

test('the new enrolment uses the particulars TPGateway accepted before', () => {
  const trainee = { fullName: 'TAN AH KOW', dateOfBirth: '1980-01-31', contactNumber: { countryCode: '65', phoneNumber: '9123 4567' } };
  const want = { traineeName: 'TAN AH KOW', dateOfBirth: '1980-01-31', contactNumber: '91234567' };
  assert.deepEqual(traineeFromSsgRecord({ enrolment: { trainee } }), want);
  assert.deepEqual(traineeFromSsgRecord({ trainee: { ...trainee, dateOfBirth: '19800131' } }), want);
  assert.deepEqual(traineeFromSsgRecord({ trainee: { fullName: ' ', dateOfBirth: 'n/a' } }), {});
  assert.deepEqual(traineeFromSsgRecord(null), {});
});

test('while the new course run takes no enrolments, the learner is already on the new class (user request 2026-12-21)', () => {
  const src = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');
  assert.ok(calendarHasLearnersSql('cr').includes(`'${RESCHEDULE_WAITING_SOURCE}'`), 'a held place puts the class on the Admin Calendar');
  const route = src('../pages/api/external/reschedule-request.ts');
  const pending = route.slice(route.indexOf('if (result.pending)'), route.indexOf('if (result.error &&'));
  assert.match(pending, /result\.held === 'new'/);
  assert.match(pending, /settleNewClassCalendar\(target\.uuid\)/);
  assert.match(pending, /afterLearnerMoved\(/);
  assert.match(route, /&& !\(await findWaitingPlace\(target\.uuid, current\.uuid, rr\.learner_email\)\)/, 'a held place is not "already moved"');
  assert.match(src('../components/training-provider/sharedSubflowPhases.ts'), /only the enrolment waits/);
});

test('SSG allows one enrolment per course: refused for that, the old one is cancelled first (user rule 2026-12-21)', () => {
  for (const m of ['Duplicate enrolment record', 'Trainee is already enrolled in this course', 'Trainee has already been enrolled', 'Enrolment already exists']) assert.equal(refusedAsDoubleEnrolment(m), true, m);
  for (const m of ['TGS-407 - Course run not found', 'TGS-403 - Please verify particulars of this trainee', 'TGS-409 - Invalid Employer UEN', 'SSG HTTP 500', '', null, undefined]) assert.equal(refusedAsDoubleEnrolment(m), false, String(m));
  const whole = readFileSync(new URL('../lib/reschedule/reEnrolOnNewRun.ts', import.meta.url), 'utf8');
  const re = whole.slice(whole.indexOf('export async function reEnrolOnNewRun('));
  assert.ok(re.indexOf('guardAttendedLearner(') < re.indexOf('refusedAsDoubleEnrolment(made.message)'), 'a learner who attended is never cancelled');
});
