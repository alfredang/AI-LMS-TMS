import test from 'node:test';
import assert from 'node:assert/strict';
import pool from '../lib/db';
import adminUpdate from '../pages/api/admin/update-profile';
import updateDeveloper from '../pages/api/profile/update-developer';
import updateTrainer from '../pages/api/profile/update-trainer';
import profileUpdate from '../pages/api/profile-update';
import profileNew from '../pages/api/profile-new';
import trainerProfile from '../pages/api/profile/trainer';
import developerProfile from '../pages/api/profile/developer';
import multiRole from '../pages/api/profile/multi-role';
import learnerProfiles from '../pages/api/learners/profile';
import geminiKey from '../pages/api/config/gemini-key';
import aiProvider from '../pages/api/config/ai-provider';
import tpProfile from '../pages/api/training-provider-profile';
import tpInfo from '../pages/api/training-provider/info';
import submissions from '../pages/api/submissions/index';
import submitLink from '../pages/api/assessments/submit-link';
import { mayAccessAccount } from '../lib/auth/accountAccess';
import { bearer, fakeDb, fakeReq, fakeRes } from './helpers/fakeApi';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const setup = (t: any, roles: string[], rest?: any) => {
  const db = fakeDb([{ id: ME, roles }], rest);
  t.mock.method(pool, 'query', db.query);
  t.mock.method(pool, 'connect', async () => ({ query: db.query, release: () => undefined }));
  for (const m of ['log', 'warn', 'error'] as const) t.mock.method(console, m, () => undefined);
  return db;
};
const run = async (handler: any, over: any) => {
  const res = fakeRes();
  await handler(fakeReq({ headers: bearer(ME), ...over }), res);
  return res;
};
const wrote = (db: any) => db.log.filter((q: any) => /^\s*(UPDATE|INSERT|DELETE)/i.test(q.sql) && !/user_session|android_otp_limit/.test(q.sql));

test('who may open an account', () => {
  const u = (...r: string[]) => ({ id: ME, roles: new Set(r) });
  assert.equal(mayAccessAccount(u('learner'), ME), true);
  for (const r of ['learner', 'trainer', 'developer', 'finance', 'payroll']) assert.equal(mayAccessAccount(u(r), OTHER), false, r);
  for (const r of ['admin', 'trainingProvider']) assert.equal(mayAccessAccount(u(r), OTHER), true, r);
  assert.equal(mayAccessAccount({ id: 'service', roles: new Set(), isService: true }, OTHER), true);
});

for (const role of ['Learner', 'Trainer', 'Developer']) {
  test(`${role} cannot change or open somebody else's account`, async (t) => {
    const db = setup(t, [role]);
    const profileData = { email: 'x@example.com', password: 'new-password', name: 'X' };
    const calls: [string, any, any][] = [
      ['admin/update-profile', adminUpdate, { method: 'PUT', body: { userId: OTHER, profileData, ...profileData } }],
      ['profile/update-developer', updateDeveloper, { method: 'PUT', body: { userId: OTHER, profileData } }],
      ['profile/update-trainer', updateTrainer, { method: 'PUT', body: { userId: OTHER, profileData } }],
      ['profile-update', profileUpdate, { method: 'PUT', query: { userId: OTHER }, body: { userId: OTHER, role: 'learner', profileData, ...profileData } }],
      ['profile/trainer', trainerProfile, { query: { userId: OTHER } }],
      ['profile/developer', developerProfile, { query: { userId: OTHER } }],
      ['profile/multi-role', multiRole, { query: { userId: OTHER } }],
      ['profile-new', profileNew, { query: { userId: OTHER, role: 'learner' } }],
      ['profile-new (company)', profileNew, { query: { userId: ME, role: 'training_provider' } }],
    ];
    for (const [name, handler, over] of calls) {
      const res = await run(handler, over);
      assert.equal(res.statusCode, 403, `${name}: ${JSON.stringify(res.body)}`);
    }
    assert.deepEqual(wrote(db), []);
  });
}

test('learners and trainers cannot read keys, company settings or other learners', async (t) => {
  setup(t, ['Learner', 'Trainer']);
  for (const [name, handler, query] of [
    ['ai-provider', aiProvider, {}], ['training-provider-profile', tpProfile, { userId: ME }],
    ['learners/profile', learnerProfiles, {}],
  ] as [string, any, any][]) {
    assert.equal((await run(handler, { query })).statusCode, 403, name);
  }
});

test('nobody signed in reads the AI key itself, staff included', async (t) => {
  setup(t, ['Admin', 'Training Provider']);
  assert.equal((await run(geminiKey, { query: {} })).statusCode, 401);
});

test('a learner reads and adds only their own submissions', async (t) => {
  const db = setup(t, ['Learner']);
  assert.equal((await run(submissions, { query: { userId: OTHER, courseId: 'c' } })).statusCode, 403);
  assert.equal((await run(submissions, { query: { userId: ME, courseId: 'c' } })).statusCode, 200);
  assert.equal((await run(submitLink, { query: { userId: OTHER, courseRunId: 'r' } })).statusCode, 403);
  assert.equal((await run(submitLink, { query: { userId: ME, courseRunId: 'r' } })).statusCode, 200);
  const body = { userId: OTHER, courseRunId: 'r', assessmentType: 'written', fileName: 'a.pdf', fileUrl: 'https://example.com/a.pdf' };
  assert.equal((await run(submitLink, { method: 'POST', body })).statusCode, 403);
  assert.deepEqual(wrote(db), []);
});

test('the public company details carry no key, code or password', async (t) => {
  const secret = 'S3CRET-VALUE';
  setup(t, [], () => [new Proxy({}, {
    get: (_o, k) => k !== 'force_first_password_change' && /key|secret|token|password|default_otp|webhook|credential/i.test(String(k)) ? secret : typeof k === 'string' ? `v-${k}` : undefined,
  })]);
  for (const query of [{}, { userId: OTHER }]) {
    const res = fakeRes();
    await tpInfo(fakeReq({ query }), res);
    assert.equal(res.statusCode, 200);
    const text = JSON.stringify(res.body);
    assert.ok(!text.includes(secret), text.slice(0, 400));
    assert.ok(!/defaultOtp|apiKey|webhook/i.test(text));
  }
});
