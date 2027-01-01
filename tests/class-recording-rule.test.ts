import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classOfRecording, isOpenToAnyone, parseRecordingName, type RecordingEvent, type RecordingRun } from '../lib/google-drive/classRecordingRule';
import { NO_RECORDING_REASON, recordingSteps, type RecordingFacts } from '../lib/google-drive/classRecordingTrackRule';
import { executionStatus, settleSteps } from '../lib/sop/workflowExecutionRule';
import { SOP_FLOW_JOBS } from '../lib/sop/sopFlowStatusRule';

// User request, 2026-12-30: every class on Google Meet is recorded and the recording saved in its class folder.
const src = (p: string) => readFileSync(p, 'utf8');
const TITLE = '[VIRTUAL] Day 1 - WSQ - Negotiation Tactics';
const name = (date = '2026-12-27') => ({ title: TITLE, date });
const run = (o: Partial<RecordingRun> = {}): RecordingRun => ({ id: 'a', runCode: '1499220', courseCode: 'TGS-2026000001', title: 'Negotiation Tactics',
  startDate: '2026-12-27', endDate: '2026-12-28', eventIds: [], ...o });
const event = (o: Partial<RecordingEvent> = {}): RecordingEvent => ({ id: 'e1', title: TITLE, date: '2026-12-27', attachments: ['f1'], runCode: '1499220', ...o });
const reason = (m: ReturnType<typeof classOfRecording>) => (m.run ? 'matched' : m.reason);

test('a Meet recording is known by its file name; any other video is not', () => {
  assert.deepEqual(parseRecordingName('[VIRTUAL] Day 1 - WSQ - Negotiation Tactics - 2026/12/27 09:07 GMT+08:00 - Recording'), name());
  assert.equal(parseRecordingName('Day 2 - WSQ - CCNA - 2026/12/05 09:23 GMT+08:00 - Recording 4')?.date, '2026-12-05');
  for (const other of ['Screen Recording 2026-12-27.mp4', 'Course video.mp4', '', null]) assert.equal(parseRecordingName(other), null);
});

test('the class is the one on the calendar event the file is attached to', () => {
  assert.equal(classOfRecording('f1', name(), [event()], [run()]).run?.id, 'a');
  // The event is one of the class's own, though its text names no run.
  assert.equal(classOfRecording('f1', name(), [event({ runCode: null })], [run({ eventIds: ['e1'] })]).run?.id, 'a');
  // Two classes of one course share a title: the attachment decides, not the title.
  const twin = event({ id: 'e2', attachments: ['f2'], runCode: '1499221' });
  assert.equal(classOfRecording('f2', name(), [event(), twin], [run(), run({ id: 'b', runCode: '1499221' })]).run?.id, 'b');
});

test('a file Google did not attach is matched by title and day, only when one class fits', () => {
  const bare = event({ attachments: [] });
  assert.equal(classOfRecording('f9', name(), [bare], [run()]).run?.id, 'a');
  assert.match(reason(classOfRecording('f9', name('2026-12-28'), [bare], [run()])), /no calendar event/);
  assert.match(reason(classOfRecording('f9', name(), [bare, event({ id: 'e2', attachments: [], runCode: '1499221' })],
    [run(), run({ id: 'b', runCode: '1499221' })])), /more than one class/);
});

test('a recording is never filed under a class not held that day, an unknown class or a non-WSQ class', () => {
  assert.match(reason(classOfRecording('f1', name('2026-12-22'), [event()], [run()])), /not a day of run 1499220/);
  assert.match(reason(classOfRecording('f1', name(), [event({ runCode: null })], [run()])), /names no class/);
  assert.match(reason(classOfRecording('f1', name(), [event()], [run({ courseCode: 'C004156' })])), /not a funded class/);
});

test('a class video never goes in a folder anyone with the link can open', () => {
  assert.equal(isOpenToAnyone([{ type: 'user' }, { type: 'anyone' }]), true);
  assert.equal(isOpenToAnyone([{ type: 'user' }, { type: 'domain' }]), false);
  // Limited to named people: Drive still lists the link access, for the name only.
  assert.equal(isOpenToAnyone([{ type: 'anyone', view: 'metadata' }]), false);
  assert.match(src('lib/google-drive/classRecordings.ts'), /if \(isOpenToAnyone\(data\.permissions\)\s*&& !\(await limitToClass\([\s\S]{0,200}\) \{\s*throw new LeaveRecording/);
  assert.doesNotMatch(src('lib/google-drive/classRecordings.ts'), /permissions\.delete|sendNotificationEmail: true/);
});

const facts = (o: Partial<RecordingFacts> = {}): RecordingFacts => ({ meetLink: 'https://meet.google.com/a', room: { ok: true, onSince: '2026-12-30T01:00:00Z' },
  days: ['2026-12-30', '2026-12-31'], files: [], trackedFrom: '2026-12-30', today: '2026-12-31', ...o });
const track = (o: Partial<RecordingFacts> = {}) => { const steps = settleSteps(recordingSteps(facts(o))); return { steps, status: executionStatus(steps), bad: steps.filter((s) => s.status === 'failed') }; };
const saved = (day: string) => ({ day, status: 'saved' as const, at: `${day}T12:00:00Z` });

test('Execution tab: a class day is Processing until the end of the next day, then Failed with the reason', () => {
  assert.equal(track().status, 'processing');
  const late = track({ today: '2027-01-01' });
  assert.equal(late.status, 'failed');
  assert.deepEqual(late.bad.map((s) => s.name), ['Day 1 (30 Dec): recording saved in the class folder']);
  assert.equal(late.bad[0].detail, NO_RECORDING_REASON);
  // Saved later: green again.
  assert.equal(track({ today: '2027-01-05', files: [saved('2026-12-30'), saved('2026-12-31')] }).status, 'completed');
});

test('Execution tab: no Meet, auto-recording refused and a save that failed are red on their own step', () => {
  assert.match(track({ meetLink: null, room: null }).bad[0].detail!, /no Google Meet link/);
  assert.equal(track({ room: { ok: false, message: 'Not the owner' } }).bad[0].detail, 'Not the owner');
  const file = track({ files: [{ day: '2026-12-30', status: 'failed', at: null, error: 'Drive quota' }] });
  assert.match(file.bad[0].detail!, /could not be saved: Drive quota/);
});

test('Execution tab: a day from before the TMS kept track is not a failure, and an old class never checked is not one either', () => {
  const old = track({ days: ['2026-12-01', '2026-12-02'], room: null, files: [saved('2026-12-01')], today: '2027-01-10' });
  assert.equal(old.status, 'completed');
  assert.deepEqual(old.steps.map((s) => s.status), ['completed', 'skipped', 'completed', 'skipped']);
});

test('the job records what the Execution tab shows, and a class stopped there is left alone', () => {
  const code = src('lib/google-drive/classRecordings.ts');
  for (const call of ['logRoomCheck(', 'logRecording(', 'logFiledRecordings(', 'isStopped(']) assert.ok(code.includes(call), call);
  assert.match(src('lib/sop/workflowExecutions.ts'), /'lesson-delivery': \[[^\n]*after\(recordingTables, classRecordings\)[^\n]*\]/);
});

test('recordings are moved, never deleted, and nothing from Google Calendar is written to a class', () => {
  const code = src('lib/google-drive/classRecordings.ts');
  assert.doesNotMatch(code, /files\.(delete|copy)|trashed: true|\b(UPDATE|INSERT INTO|DELETE FROM)\b|getCalendarClient/);
  assert.match(code, /assessmentHomeProperties\(\{ folderId, courseRunId: run\.id \}\)/);
});

test('the Delivery and Assessment Agentic Flow draws the job, lists its runs and keeps it opt-in', () => {
  assert.ok(SOP_FLOW_JOBS['lesson-delivery'].includes('save_class_recordings'));
  assert.match(src('lib/scheduler/scheduler.ts'), /id: 'save_class_recordings',[\s\S]{0,1100}cron_expression: '50 \* \* \* \*'[\s\S]{0,200}default_enabled: false/);
  const chart = src('components/training-provider/TrainingDeliveryFlowChart.tsx');
  const main = chart.slice(0, chart.indexOf('export const CERTIFICATE_SUBFLOW_PHASES'));
  for (const id of ['d-recording', 'r-ended', 'r-class', 'r-save', 'r-saved', 'r-tracked', 'e-asr-mail', 'e-evaluation-subflow']) assert.ok(main.includes(`id: '${id}'`), id);
});
