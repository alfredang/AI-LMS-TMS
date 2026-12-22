import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeSessionKpis, traineeSignIns } from '../lib/attendance/sessionKpis';
import { mergeLiveAttendance } from '../lib/ssg/liveAttendance';

// Shape of a real case (2026-12-22, run 1225216 S1): SSG's E-Attendance List showed 8 trainees,
// the E-Attendance Check said 7, because one trainee matched no enrolment NRIC. Names are made up.
const SESSION = 'TGS-2023037472-1225216-S1';
const enrol = (nric: string, fullName: string, status = 'Confirmed') => ({ status, trainee: { id: nric, fullName } });
const enrolments = [
  enrol('T0000001A', 'HO AH BENG'),
  enrol('T0000002B', 'GOH SIEW LAN'),
  enrol('T0000003C', 'KOH BOON KIAT'),
  enrol('T0000004D', 'TAN AH KOW', 'Cancelled'),
];
const roster = enrolments.map(e => ({ nric: e.trainee.id, name: e.trainee.fullName }));
const live = [{
  sessionId: SESSION,
  attendees: [
    { name: 'HO AH BENG', attendeeType: 'Trainee', signedInAt: null },
    { name: 'GOH SIEW LAN', attendeeType: 'Trainee', signedInAt: null },
    { name: 'LEE MEI LING', attendeeType: 'Trainee', signedInAt: null },
    { name: 'TRAINER ONE', attendeeType: 'Trainer', signedInAt: null },
  ],
}];

test('every trainee on SSG\'s live list is counted, matched to an enrolment or not', () => {
  const merged = mergeLiveAttendance([], live, SESSION, roster);
  assert.equal(merged.added, 2);
  assert.deepEqual(merged.unmatched, ['LEE MEI LING']);
  const k = computeSessionKpis(enrolments, merged.records, []);
  assert.equal(k.eAttendance, 3, 'equals SSG\'s list of trainees');
  assert.equal(k.enrolments, 3);
  assert.deepEqual(k.missingEAttendance, ['KOH BOON KIAT']);
  assert.deepEqual(k.notEnrolledSignIns, ['LEE MEI LING']);
});

test('a sign-in known only by name is not added to manual attendance', () => {
  const merged = mergeLiveAttendance([], live, SESSION, roster);
  const k = computeSessionKpis(enrolments, merged.records, []);
  assert.equal(k.manual, 2);
});

test('the trainer is listed apart and a name is counted once', () => {
  const records = [
    { status: 'Confirmed', nric: '', trainee: { id: '', name: 'Lee Mei Ling', attendeeType: 'Trainee' } },
    { status: 'Confirmed', nric: '', trainee: { id: '', name: 'LEE  MEI LING', attendeeType: 'Trainee' } },
    { status: 'Confirmed', nric: 'T9', trainee: { id: 'T9', name: 'TRAINER ONE', attendeeType: 'Trainer' } },
    { status: 'Absent', nric: 'T0000003C', trainee: { id: 'T0000003C', name: 'KOH BOON KIAT', attendeeType: 'Trainee' } },
  ];
  const s = traineeSignIns(records, new Set(['T0000003C']));
  assert.equal(s.keys.size, 1);
  assert.deepEqual(s.staff, ['TRAINER ONE']);
});

test('a sign-in by NRIC that is not a confirmed enrolment is named', () => {
  const records = [{ status: 'Confirmed', nric: 'T0000004D', trainee: { id: 'T0000004D', name: 'TAN AH KOW', attendeeType: 'Trainee' } }];
  const k = computeSessionKpis(enrolments, records, []);
  assert.equal(k.eAttendance, 1);
  assert.deepEqual(k.notEnrolledSignIns, ['TAN AH KOW']);
});
