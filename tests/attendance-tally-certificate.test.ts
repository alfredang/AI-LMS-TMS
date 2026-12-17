import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  attendanceTallyRecipients, sessionStartedBy, sessionTallies, untalliedSessions,
} from '../lib/attendance/attendanceTallyRule';
import { EMAIL_TEAM_CC } from '../lib/staffTeams/staffTeamRule';

// User rules, 2026-12-17:
//  - "if [e-attendance, manual attendance and SSG enrolment] does not tally, just need to send an
//    email to trainer at 11AM to follow up and cc to operation team";
//  - "send the certificate of achievement as long as the learner meets 60% of the attendance,
//    ignore assessment, for all classes ended on the day" (6:30 PM), "remove all the unnecessary checks".

test('the three attendance figures must match', () => {
  assert.equal(sessionTallies({ label: 'AM', enrolled: 14, eAttendance: 14, manual: 14 }), true);
  assert.equal(sessionTallies({ label: 'AM', enrolled: 14, eAttendance: 13, manual: 14 }), false);
  assert.equal(sessionTallies({ label: 'AM', enrolled: 14, eAttendance: 14, manual: 15 }), false);
  assert.deepEqual(untalliedSessions([
    { label: 'AM', enrolled: 3, eAttendance: 3, manual: 3 },
    { label: 'PM', enrolled: 3, eAttendance: 2, manual: 3 },
  ]).map((s) => s.label), ['PM']);
});

test('only sessions that have started by 11 AM are compared', () => {
  assert.equal(sessionStartedBy('09:15', '11:00'), true);
  assert.equal(sessionStartedBy('14:00', '11:00'), false);
  assert.equal(sessionStartedBy(null, '11:00'), true);
});

test('to the trainer, Cc the Operations team; no trainer goes to Operations', () => {
  assert.deepEqual(attendanceTallyRecipients(['T@x.com'], ['cc@x.com'], ['ops@x.com']), { to: ['t@x.com'], cc: ['cc@x.com', 'ops@x.com'] });
  assert.deepEqual(attendanceTallyRecipients([], [], ['ops@x.com', 'ops2@x.com']), { to: ['ops@x.com', 'ops2@x.com'], cc: [] });
  assert.deepEqual(EMAIL_TEAM_CC.attendance_tally_followup, ['operations']);
});

test('the 7 PM ASR email carries the signed attendance sheet and copies Finance and Operations', () => {
  assert.deepEqual(EMAIL_TEAM_CC.asr_assessor, ['finance', 'operations']);
  const src = fs.readFileSync(new URL('../pages/api/external/auto-send-asr-to-assessor.ts', import.meta.url), 'utf8');
  assert.match(src, /buildSignedSheetPdf/);
  assert.match(src, /saveAttendanceSheetsToDrive/);
  assert.match(src, /ccWithTeams\('asr_assessor'/);
});

test('the certificate job checks attendance only, for classes ending on the day', () => {
  const src = fs.readFileSync(new URL('../pages/api/external/auto-create-certificates.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /assessment_status/, 'assessment must not be checked');
  assert.doesNotMatch(src, /30 days/, 'no 30-day look-back');
  assert.match(src, /cr\.end_date = COALESCE\(\$1::date, \(NOW\(\) AT TIME ZONE 'Asia\/Singapore'\)::date\)/);
  assert.match(src, /getCertificateAttendanceThreshold/);
  const sched = fs.readFileSync(new URL('../lib/scheduler/scheduler.ts', import.meta.url), 'utf8');
  assert.match(sched, /id: 'auto_create_certificates',[\s\S]{0,900}cron_expression: '30 18 \* \* \*'/);
  assert.match(sched, /id: 'attendance_tally_followup',[\s\S]{0,900}cron_expression: '0 11 \* \* \*'/);
});
