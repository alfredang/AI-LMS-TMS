import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { employerFromSsgRecord, rescheduleSummary, shouldCancelOldClass, shouldReEnrol } from '../lib/reschedule/rescheduleRequestRule';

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
  const re = src('../lib/reschedule/reEnrolOnNewRun.ts');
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
