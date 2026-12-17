import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCourseRunEdit, buildSessionChange, prepareNewCourseRun } from '../lib/ssg/courseRunWritePayload';
import { sessionEditPatch } from '../lib/ssg/sessionEditHelpers';
import { Cryptography } from '../lib/ssg/utils/cryptography';
import type { SSGCredentials } from '../lib/ssg/services/credentials-service';
import type { PoolClient } from 'pg';

// Loading the real DB module starts migrations. Keep this process completely offline.
const pool = {
  async connect() { throw new Error('Unmocked database connection'); },
  async query(..._args: unknown[]) { throw new Error('Unmocked database query'); },
};
const dbPath = require.resolve('../lib/db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { __esModule: true, default: pool } } as NodeModule;
const { SSGCourseAPI } = require('../lib/ssg/api/course-api') as typeof import('../lib/ssg/api/course-api');
const { preserveCourseRunTrainers } = require('../lib/ssg/preserveCourseRunTrainers') as typeof import('../lib/ssg/preserveCourseRunTrainers');

const courseReferenceNumber = 'TGS-TEST';
const existing = {
  id: '123', referenceNumber: courseReferenceNumber,
  courseStartDate: 20270107, courseEndDate: 20270108,
  registrationOpeningDate: 20261101, registrationClosingDate: 20270106,
  intakeSize: 50, threshold: 20, registeredUserCount: 3,
  venue: { block: '12', street: 'Example Road', floor: '07', unit: '86', room: 'Lab A', wheelChairAccess: true },
  modeOfTraining: '1', scheduleInfo: 'Existing description', scheduleInfoType: { code: '01', description: 'Description' },
  courseAdminEmail: 'training@example.test', courseVacancy: { code: 'L', description: 'Limited' },
  file: { Name: 'schedule.pdf', content: 'c2NoZWR1bGU=' }, notShownToPublic: true,
  attendanceTaken: false, qrCodeLink: 'read-only', linkCourseRunTrainer: [],
};

test('venue patch preserves unrelated writable SSG fields and drops response-only metadata', () => {
  const trainerLinks = [{ trainer: { idNumber: 'TEST001' } }];
  const run = buildCourseRunEdit(existing, { courseReferenceNumber, street: 'New Street' }, trainerLinks);
  assert.deepEqual(run.venue, { ...existing.venue, street: 'New Street' });
  for (const field of ['intakeSize', 'threshold', 'registeredUserCount', 'courseAdminEmail', 'courseVacancy', 'file', 'scheduleInfo', 'modeOfTraining', 'notShownToPublic'] as const) {
    assert.deepEqual(run[field], existing[field], field);
  }
  assert.equal(run.linkCourseRunTrainer, trainerLinks);
  assert.deepEqual(run.registrationDates, { opening: 20261101, closing: 20270106 });
  assert.deepEqual(run.courseDates, { start: 20270107, end: 20270108 });
  assert.equal('qrCodeLink' in run, false);
  assert.equal('attendanceTaken' in run, false);
  assert.equal('sessions' in run, false);
  assert.equal(existing.venue.street, 'Example Road');
});

test('editing an existing zero preserves it, while required missing capacity stops the edit', () => {
  const run = buildCourseRunEdit({ ...existing, intakeSize: 0, threshold: '0' }, { courseReferenceNumber }, []);
  assert.equal(run.intakeSize, 0);
  assert.equal(run.threshold, 0);
  assert.throws(() => buildCourseRunEdit({ ...existing, threshold: undefined }, { courseReferenceNumber }, []), /threshold/);
  assert.equal(buildCourseRunEdit(existing, { courseReferenceNumber, threshold: 25 }, []).threshold, 25);
});

test('session-only move inherits live session details and changes the course window only when needed', () => {
  const session = { sessionId: '55', startDate: 20270108, endDate: 20270108, startTime: '09:00', endTime: '17:00', modeOfTraining: '4', venue: { room: 'Session lab' } };
  const moved = buildSessionChange({ sessionId: '55', startDate: '2027-01-10', endDate: '2027-01-10' }, 'update', session);
  assert.deepEqual(moved, { ...session, action: 'update', startDate: '20270110', endDate: '20270110' });
  const update = buildCourseRunEdit(existing, { courseReferenceNumber }, [], [moved]);
  assert.deepEqual(update.courseDates, { start: 20270107, end: 20270110 });
  assert.deepEqual(update.venue, existing.venue);
  assert.equal(update.intakeSize, 50);
  assert.equal(update.threshold, 20);
  const removed = buildCourseRunEdit(existing, { courseReferenceNumber }, [], [buildSessionChange({ sessionId: '55' }, 'delete', session)]);
  assert.deepEqual(removed.courseDates, { start: 20270107, end: 20270108 });
});

test('moving a session in the date-only UI keeps the live duration, time and venue', () => {
  const original = { startDate: '2027-01-08', startTime: '09:00', modeOfTraining: 4 };
  const patch = sessionEditPatch({
    ...original, id: '55', startDate: '2027-01-31', endDate: '2027-01-31',
    modeOfTraining: '4', venue: { room: 'Stale browser venue' },
  }, original);
  const current = { startDate: 20270108, endDate: 20270109, startTime: '10:00', modeOfTraining: '4', venue: { room: 'Live venue' } };
  const moved = buildSessionChange(patch, 'update', current);
  assert.deepEqual(moved, { ...current, action: 'update', sessionId: '55', startDate: '20270131', endDate: '20270201' });
});

test('new flat and nested runs use Company Settings and honor an explicit valid override', () => {
  const settings = { intakeSize: 50, threshold: 20 };
  const nest = prepareNewCourseRun({ courseDates: { start: 20270107, end: 20270107 }, intakeSize: null, threshold: '' }, settings);
  assert.deepEqual([nest.intakeSize, nest.threshold], [50, 20]);
  const flat = prepareNewCourseRun({ courseStartDate: '2027-01-07', courseEndDate: '2027-01-07', intakeSize: 35, threshold: 0 }, settings);
  assert.deepEqual([flat.intakeSize, flat.threshold], [35, 0]);
  assert.deepEqual(flat.courseDates, { start: 20270107, end: 20270107 });
});

test('the publish entry point puts Company Settings capacity into the outgoing SSG payload', async (t) => {
  const encryptionKey = Cryptography.generateKey();
  const api = new SSGCourseAPI('https://ssg.example.test', { encryptionKey, uen: 'SYNTHETIC' } as SSGCredentials);
  t.mock.method(pool, 'connect', async () => ({
    async query(sql: string) {
      return sql.includes('admin_settings')
        ? { rows: [{ admin_settings: { directApplicationIntakeSize: 60, directApplicationThreshold: 15 } }] }
        : { rows: [{ ok: true }] };
    },
    release() {},
  }));
  t.mock.method(api, 'searchCourseRunsByCode', async () => ({ status: 200, data: { course: { runs: [] } } }));
  const transport = t.mock.method((api as any).httpClient, 'request', async ({ body }: { body: string }) => {
    const [run] = Cryptography.decryptJSON(encryptionKey, body).course.runs;
    assert.deepEqual([run.intakeSize, run.threshold], [60, 15]);
    return { status: 200, data: {} };
  });
  const result = await api.publishCourseRuns(courseReferenceNumber, [{ courseDates: { start: 20270107, end: 20270108 } }]);
  assert.equal(result.status, 200);
  assert.equal(transport.mock.callCount(), 1);
});

test('trainer edit reads SSG and sends capacity and venue through the encrypted writer', async (t) => {
  const encryptionKey = Cryptography.generateKey();
  const api = new SSGCourseAPI('https://ssg.example.test', { encryptionKey, uen: 'SYNTHETIC' } as SSGCredentials);
  t.mock.method(pool, 'connect', async () => ({ query: async () => ({ rows: [{ ok: true }] }), release() {} }));
  const view = t.mock.method(api, 'viewCourseRun', async () => ({ status: 200, data: { course: { run: existing } } }));
  const requests: { course: { run: Record<string, any> } }[] = [];
  const transport = t.mock.method((api as any).httpClient, 'request', async ({ body }: { body: string }) => {
    requests.push(Cryptography.decryptJSON(encryptionKey, body));
    return { status: 200, data: {} };
  });
  const result = await api.editCourseRunTrainerOnly('123', { courseReferenceNumber, linkCourseRunTrainer: [] });
  assert.equal(result.status, 200);
  assert.equal(view.mock.callCount(), 1);
  assert.equal(transport.mock.callCount(), 1);
  assert.deepEqual([requests[0].course.run.intakeSize, requests[0].course.run.threshold], [50, 20]);
  assert.deepEqual(requests[0].course.run.venue, existing.venue);
  assert.deepEqual(requests[0].course.run.linkCourseRunTrainer, []);
  await api.editCourseRunTrainerOnly('123', { courseReferenceNumber });
  assert.equal(transport.mock.callCount(), 1);
});

test('unreadable preservation fields and stale session dates block the SSG write', async (t) => {
  const api = new SSGCourseAPI('https://ssg.example.test', {
    encryptionKey: Cryptography.generateKey(), uen: 'SYNTHETIC',
  } as SSGCredentials);
  t.mock.method(pool, 'connect', async () => ({ query: async () => ({ rows: [{ ok: true }] }), release() {} }));
  let venue: typeof existing.venue | undefined;
  t.mock.method(api, 'viewCourseRun', async () => ({ status: 200, data: { course: { run: { ...existing, venue } } } }));
  const transport = t.mock.method((api as any).httpClient, 'request', async () => ({ status: 200, data: {} }));
  const edit = await api.editCourseRun('123', { courseReferenceNumber, street: 'New Street' });
  assert.match(edit.error?.message ?? '', /venue/);
  venue = existing.venue;
  t.mock.method(api, 'viewCourseSessions', async () => ({
    status: 200, data: { result: { sessions: [{ sessionId: '55', startDate: 20270108 }] } },
  }));
  const result = await api.deleteSessionsFromCourseRun('123', { courseReferenceNumber }, [{
    sessionId: '55', expectedStartDate: '2027-01-07',
  }]);
  assert.match(result.error?.message ?? '', /session date has changed/);
  assert.equal(transport.mock.callCount(), 0);
});

test('overlapping TMS edits of the same run keep each other’s changes', async (t) => {
  const encryptionKey = Cryptography.generateKey();
  const api = new SSGCourseAPI('https://ssg.example.test', { encryptionKey, uen: 'SYNTHETIC' } as SSGCredentials);
  t.mock.method(pool, 'connect', async () => ({ query: async () => ({ rows: [{ ok: true }] }), release() {} }));
  let live = existing;
  t.mock.method(api, 'viewCourseRun', async () => ({ status: 200, data: { course: { run: live } } }));
  const transport = t.mock.method((api as any).httpClient, 'request', async ({ body }: { body: string }) => {
    await new Promise((resolve) => setImmediate(resolve));
    const sent = Cryptography.decryptJSON(encryptionKey, body).course.run;
    live = { ...live, ...sent };
    return { status: 200, data: {} };
  });
  const results = await Promise.all([
    api.editCourseRun('123', { courseReferenceNumber, street: 'New address' }),
    api.editCourseRun('123', { courseReferenceNumber, threshold: 25 }),
  ]);
  assert.deepEqual(results.map((result) => result.status), [200, 200]);
  assert.equal(transport.mock.callCount(), 2);
  assert.equal(live.venue.street, 'New address');
  assert.deepEqual([live.intakeSize, live.threshold], [50, 25]);
});

test('a masked assigned trainer is preserved only when identity and suffix match uniquely', async (t) => {
  const query = t.mock.method(pool, 'query', async () => ({ rows: [{ nric: 'T0000001Z' }] }));
  const links = [{ trainer: { idNumber: '*****001Z', name: 'Synthetic Trainer' } }];
  const db = pool as unknown as Pick<PoolClient, 'query'>;
  const [link] = await preserveCourseRunTrainers(links, db);
  assert.equal(link.trainer.idNumber, 'T0000001Z');
  assert.deepEqual(query.mock.calls[0].arguments[1], ['001Z', 'Synthetic Trainer', '']);
  query.mock.mockImplementation(async () => ({ rows: [{ nric: 'T0000001Z' }, { nric: 'T1110001Z' }] }));
  await assert.rejects(preserveCourseRunTrainers(links, db), /uniquely matched/);
});
