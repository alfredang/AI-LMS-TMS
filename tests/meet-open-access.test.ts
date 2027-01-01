import { test, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { isOpenAccess } from '../lib/calendar/meetRecordingRule';

// Rule 2026-12-31: anyone with a class's Google Meet link joins without asking.
const LINK = 'https://meet.google.com/abc-defg-hij';
let ensure: typeof import('../lib/calendar/meetRecording').ensureMeetAutoRecording;
let space: { name: string; config: any };
let patches: string[];
let refuse = '';

before(async () => {
  process.env.DATABASE_URL = 'postgres://127.0.0.1:9/none';
  ({ ensureMeetAutoRecording: ensure } = await import('../lib/calendar/meetRecording'));
});
beforeEach(() => {
  process.env.ENABLE_CALENDAR_WRITES = 'true';
  patches = []; refuse = '';
  space = { name: 'spaces/s1', config: { accessType: 'TRUSTED', artifactConfig: { recordingConfig: { autoRecordingGeneration: 'OFF' } } } };
  mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      const mask = decodeURIComponent(String(url).split('updateMask=')[1]);
      patches.push(mask);
      if (refuse && mask.includes(refuse)) return new Response(JSON.stringify({ error: { message: 'Refused' } }), { status: 400 });
      Object.assign(space.config, JSON.parse(String(init.body)).config);
    }
    return new Response(JSON.stringify(space), { status: 200 });
  });
});
afterEach(() => { mock.restoreAll(); delete process.env.ENABLE_CALENDAR_WRITES; });

test('only OPEN lets anyone with the link in', () => {
  assert.equal(isOpenAccess({ config: { accessType: 'OPEN' } }), true);
  for (const accessType of ['TRUSTED', 'RESTRICTED', undefined]) assert.equal(isOpenAccess({ config: { accessType } }), false);
  assert.equal(isOpenAccess(null), false);
});

test('a class room is opened and records', async () => {
  const r = await ensure(LINK, { token: 't' });
  assert.equal(r.access, 'opened'); assert.equal(r.status, 'turned_on');
  assert.equal(space.config.accessType, 'OPEN');
});

test('a room that already records is still opened, and an open one is left alone', async () => {
  space.config.artifactConfig.recordingConfig.autoRecordingGeneration = 'ON';
  assert.deepEqual([(await ensure(LINK, { token: 't' })).access, patches], ['opened', ['config.accessType']]);
  const again = await ensure(LINK, { token: 't' });
  assert.equal(again.access, 'open'); assert.equal(again.status, 'on'); assert.equal(patches.length, 1);
});

test('a refusal of one setting does not stop the other', async () => {
  refuse = 'accessType';
  let r = await ensure(LINK, { token: 't' });
  assert.equal(r.access, 'failed'); assert.equal(r.accessMessage, 'Refused'); assert.equal(r.status, 'turned_on');
  space.config.artifactConfig.recordingConfig.autoRecordingGeneration = 'OFF'; refuse = 'artifactConfig';
  r = await ensure(LINK, { token: 't' });
  assert.equal(r.access, 'opened'); assert.equal(r.status, 'error');
});

test('a dry run, or a machine that may not write, changes nothing', async () => {
  assert.equal((await ensure(LINK, { token: 't', dryRun: true })).access, 'would_open');
  process.env.ENABLE_CALENDAR_WRITES = 'false';
  assert.equal((await ensure(LINK, { token: 't' })).access, 'would_open');
  assert.equal(patches.length, 0);
});
