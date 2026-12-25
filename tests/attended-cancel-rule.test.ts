import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { attendedBlockMessage, cancelBlockedByAttendance, LEARNER_ATTENDED_CODE } from '../lib/enrolment/attendedCancelRule';

const read = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('a learner marked present is not cancelled or removed without an explicit override', () => {
  assert.equal(cancelBlockedByAttendance({ presentSessions: 3 }), true);
  assert.equal(cancelBlockedByAttendance({ presentSessions: 1, override: false }), true);
  assert.equal(cancelBlockedByAttendance({ presentSessions: 3, override: true }), false);
});

test('a learner with no present mark, or an unreadable count, is not blocked', () => {
  assert.equal(cancelBlockedByAttendance({ presentSessions: 0 }), false);
  assert.equal(cancelBlockedByAttendance({ presentSessions: null }), false);
});

test('the message names the learner and the sessions', () => {
  const m = attendedBlockMessage('CHONG ENG SOON', 3, 'cancel');
  assert.match(m, /CHONG ENG SOON/);
  assert.match(m, /3 sessions/);
  assert.match(attendedBlockMessage('x', 1, 'remove'), /1 session of/);
  assert.equal(LEARNER_ATTENDED_CODE, 'LEARNER_ATTENDED');
});

test('every cancel and removal path goes through the guard', () => {
  for (const f of [
    'lib/ssg/mutateEnrolmentForLearner.ts',
    'lib/ssg/services/enrolment-service.ts',
    'lib/enrolment/cancelEnrolmentWithCleanup.ts',
    'pages/api/admin/remove-enrollment.ts',
    'pages/api/trainer/remove-learner-from-class.ts',
    'pages/api/external/run-attendee.ts',
  ]) {
    assert.match(read(f), /guardAttendedLearner/, `${f} must call guardAttendedLearner`);
  }
});

test('the trainer route checks attendance before it deletes any attendance mark', () => {
  const src = read('pages/api/trainer/remove-learner-from-class.ts');
  assert.ok(src.indexOf('guardAttendedLearner(') < src.indexOf('DELETE FROM course_attendance'));
});

test('the attendance page never removes a learner because an SSG enrolment is Cancelled', () => {
  const src = read('components/trainer/TrainerAttendanceDashboard.tsx');
  const at = src.indexOf("if (enrolStatus === 'cancelled')");
  assert.ok(at > 0);
  assert.doesNotMatch(src.slice(at, at + 400), /remove-enrollment/);
});

test('run-attendee compares Singapore calendar days, so a class is open on its last day', () => {
  const src = read('pages/api/external/run-attendee.ts');
  assert.doesNotMatch(src, /new Date\(new Date\(\)\.toISOString\(\)\.slice\(0, 10\)\)/);
  assert.match(src, /end_ymd\) < String\(runRow\.today_ymd\)/);
});
