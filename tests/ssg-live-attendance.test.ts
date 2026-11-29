import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLiveFeedUrl,
  parseLiveFeed,
  matchRosterNric,
  mergeLiveAttendance,
  fetchLiveSessionAttendance,
  parseSessionSelections,
} from '../lib/ssg/liveAttendance';

// Shape of a real case (2026-11-29): the TPG API had 7 trainees, SSG's live list 14. Names are made up.
const SESSION = 'TGS-2023037472-1491149-S4';
const roster = [
  { nric: 'T0000001A', name: 'HO AH BENG' },
  { nric: 'T0000002B', name: 'ALEX LEE WEI MING' },
  { nric: 'T0000003C', name: 'GOH SIEW LAN' },
  { nric: 'T0000004D', name: 'RAJ KUMAR S/O MUTHU SAMY' },
  { nric: 'T0000005E', name: 'KOH BOON KIAT' },
  { nric: 'T0000005E', name: 'Benny Koh' },
];
const tpg = [
  { status: 'Confirmed', nric: 'T0000003C', trainee: { id: 'T0000003C', name: 'GOH SIEW LAN', attendeeType: 'Trainee' } },
  { status: 'Confirmed', nric: 'T9999999Z', trainee: { id: 'T9999999Z', name: 'TRAINER ONE', attendeeType: 'Trainer' } },
];
const liveBody = {
  courseRun: { courseRunId: 'RA938566', sessionId: SESSION, attendanceCode: 'DI82387' },
  attendees: [
    { nric: '', name: 'HO AH BENG', createdDate: 1795932522460, attendeeType: 'Trainee' },
    { nric: '', name: 'ALEX LEE WEI MING', createdDate: 1795932373086, attendeeType: 'Trainee' },
    { nric: '', name: 'GOH SIEW LAN', createdDate: 1795930000000, attendeeType: 'Trainee' },
    { nric: '', name: 'TRAINER ONE', createdDate: 1795930000000, attendeeType: 'Trainer' },
    { nric: '', name: 'WALK IN PERSON', createdDate: 1795930000000, attendeeType: 'Trainee' },
  ],
};

test('finds the JSON feed URL in the E-Attendance List page', () => {
  const html = `<script>let baseAttendanceUrl = "https://www.myskillsfuture.gov.sg/api/get-attendance?attendanceCode=DI82387&motCode=1&sortBy=";</script>`;
  assert.equal(parseLiveFeedUrl(html), 'https://www.myskillsfuture.gov.sg/api/get-attendance?attendanceCode=DI82387&motCode=1&sortBy=');
  assert.equal(parseLiveFeedUrl('<html>no session</html>'), null);
});

test('parses the live feed', () => {
  const live = parseLiveFeed(liveBody)!;
  assert.equal(live.sessionId, SESSION);
  assert.equal(live.attendees.length, 5);
  assert.equal(live.attendees[0].signedInAt, new Date(1795932522460).toISOString());
  assert.equal(parseLiveFeed({ attendees: [] }), null);
});

test('matches live names to roster NRICs', () => {
  assert.equal(matchRosterNric('RAJ KUMAR S/O MUTHU SAMY', roster), 'T0000004D');
  assert.equal(matchRosterNric('koh boon kiat', roster), 'T0000005E');
  assert.equal(matchRosterNric('WALK IN PERSON', roster), null);
  // two learners with the same name: no guess
  assert.equal(matchRosterNric('TAN AH KOW', [{ nric: 'A1', name: 'TAN AH KOW' }, { nric: 'B2', name: 'TAN AH KOW' }]), null);
});

test('adds live sign-ins the TPG API does not have yet, and nothing else', () => {
  const r = mergeLiveAttendance(tpg, parseLiveFeed(liveBody), SESSION, roster);
  assert.equal(r.added, 2); // Ho + Lee; Goh already in TPG; trainer skipped
  assert.deepEqual(r.unmatched, ['WALK IN PERSON']);
  const nrics = r.records.map(x => x.nric);
  assert.ok(nrics.includes('T0000001A') && nrics.includes('T0000002B'));
  assert.equal(nrics.filter(n => n === 'T0000003C').length, 1);
  const ho = r.records.find(x => x.nric === 'T0000001A');
  assert.equal(ho.status, 'Confirmed');
  assert.equal(ho.trainee.id, 'T0000001A');
  assert.equal(ho.source, 'ssg-live');
});

test('the live list of another session is never merged', () => {
  const r = mergeLiveAttendance(tpg, parseLiveFeed(liveBody), 'TGS-2023037472-1491149-S3', roster);
  assert.equal(r.added, 0);
  assert.equal(r.records.length, tpg.length);
  assert.equal(mergeLiveAttendance(tpg, null, SESSION, roster).records.length, tpg.length);
});

test('fetches page then feed; a bad code or an SSG failure gives none', async () => {
  const calls: string[] = [];
  const fake = async (url: string) => {
    calls.push(url);
    if (url.includes('/take-attendance/')) {
      return { ok: true, status: 200, text: async () => 'baseAttendanceUrl = "https://www.myskillsfuture.gov.sg/api/get-attendance?attendanceCode=DI82387&motCode=1&sortBy=";' };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify(liveBody) };
  };
  const live = await fetchLiveSessionAttendance('RA938566', fake);
  assert.equal(live.length, 1);
  assert.equal(live[0].sessionId, SESSION);
  assert.equal(calls[0], 'https://www.myskillsfuture.gov.sg/api/take-attendance/RA938566');
  assert.deepEqual(await fetchLiveSessionAttendance('../evil', fake), []);
  assert.deepEqual(await fetchLiveSessionAttendance('RA938566', async () => ({ ok: false, status: 500, text: async () => '' })), []);
  assert.deepEqual(await fetchLiveSessionAttendance('RA938566', async () => { throw new Error('network'); }), []);
});

// Real page shape at 15:57 on 2026-11-29: S4 (14:00-16:00) and S5 (16:00-18:00) both open
const PICKER = `<input type="radio" name="courseSelection" id="option1" value="1" style="display: none;">
<input type="radio" name="courseSelection" id="option2" value="2" style="display: none;">
<a onclick="onSelectSession()" class="btn btn-primary">View Attendance</a>`;

test('overlapping sessions: reads every choice of the session picker', async () => {
  assert.deepEqual(parseSessionSelections(PICKER), ['1', '2']);
  assert.deepEqual(parseSessionSelections('<html></html>'), []);
  const S5 = 'TGS-2023037472-1491149-S5';
  const fake = async (url: string) => {
    if (url.endsWith('/take-attendance/RA938566')) return { ok: true, status: 200, text: async () => PICKER };
    if (url.endsWith('?courseSelection=1')) return { ok: true, status: 200, text: async () => '"https://www.myskillsfuture.gov.sg/api/get-attendance?attendanceCode=DI82387&motCode=1&sortBy="' };
    if (url.endsWith('?courseSelection=2')) return { ok: true, status: 200, text: async () => '"https://www.myskillsfuture.gov.sg/api/get-attendance?attendanceCode=DI82388&motCode=8&sortBy="' };
    if (url.includes('DI82387')) return { ok: true, status: 200, text: async () => JSON.stringify(liveBody) };
    if (url.includes('DI82388')) return { ok: true, status: 200, text: async () => JSON.stringify({ ...liveBody, courseRun: { ...liveBody.courseRun, sessionId: S5 } }) };
    return { ok: false, status: 404, text: async () => '' };
  };
  const live = await fetchLiveSessionAttendance('RA938566', fake);
  assert.deepEqual(live.map(l => l.sessionId), [SESSION, S5]);
  assert.equal(mergeLiveAttendance(tpg, live, SESSION, roster).added, 2);
  assert.equal(mergeLiveAttendance(tpg, live, S5, roster).added, 2);
  assert.equal(mergeLiveAttendance(tpg, live, 'TGS-2023037472-1491149-S3', roster).added, 0);
});
