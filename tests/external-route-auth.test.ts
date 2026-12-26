import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import pool from '../lib/db';
import syncIds from '../pages/api/external/sync-enrolment-ids';
import syncSsg from '../pages/api/external/sync-ssg-enrolments';
import reconcile from '../pages/api/external/reconcile-enrolment-cancellations';
import resume from '../pages/api/external/auto-resume-company-applications';
import syncTrainer from '../pages/api/external/sync-trainer-to-tpg';
import upcoming from '../pages/api/external/upcoming-course-runs';
import { isServiceRequest } from '../lib/auth/serviceKey';
import { bearer, fakeDb, fakeReq, fakeRes } from './helpers/fakeApi';

const ME = '11111111-1111-4111-8111-111111111111';

test('machine routes want the key; no header, URL or missing setting stands in for it', async (t) => {
  t.mock.method(pool, 'query', fakeDb([{ id: ME, roles: ['Learner', 'Trainer'] }]).query);
  const before = { a: process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT, b: process.env.SCHEDULER_SECRET };
  t.after(() => {
    if (before.a === undefined) delete process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT; else process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT = before.a;
    if (before.b === undefined) delete process.env.SCHEDULER_SECRET; else process.env.SCHEDULER_SECRET = before.b;
  });
  delete process.env.SCHEDULER_SECRET;
  for (const key of [undefined, 'the-key']) {
    if (key) process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT = key; else delete process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT;
    for (const [name, handler] of Object.entries({ syncIds, syncSsg, reconcile, resume, syncTrainer, upcoming })) {
      for (const over of [
        {}, { headers: { 'x-internal-scheduler': '1' } }, { headers: { 'x-api-key': 'wrong' } }, { headers: { 'x-api-key': 'undefined' } },
        { query: { apiKey: 'the-key' } }, { query: { authKey: 'the-key' } }, { query: { key: 'the-key' } }, { headers: { 'x-internal-scheduler': '1', ...bearer(ME) } },
      ]) {
        const res = fakeRes();
        await handler(fakeReq({ method: 'POST', ...over }), res);
        assert.ok([401, 403].includes(res.statusCode), `${name} ${JSON.stringify(over)} -> ${res.statusCode}`);
      }
    }
  }
  assert.equal(isServiceRequest(fakeReq({ headers: { 'x-api-key': 'the-key' } })), true);
  assert.equal(isServiceRequest(fakeReq({ body: { authKey: 'the-key' } })), true);
});

test('no file trusts the old scheduler header', () => {
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(d, e.name)] : []));
  const bad = ['pages', 'lib', 'components'].flatMap(walk).filter((f) => fs.readFileSync(f, 'utf8').includes('x-internal-scheduler'));
  assert.deepEqual(bad, []);
});
