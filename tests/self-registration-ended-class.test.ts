import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import pool from '../lib/db';
import selfRegister from '../pages/api/auth/self-register';
import { findCourseRun } from '../lib/learner/selfEnrolment';
import { classEndedMessage, classEndedSql, classHasEnded, selfRegistrationWindowSql } from '../lib/class/selfRegistrationRule';
import { fakeDb, fakeReq, fakeRes } from './helpers/fakeApi';

/** User rule, 2026-12-30: nobody registers themselves with the Course Run ID of a class that has ended. */
process.env.DATABASE_URL ||= 'postgres://nobody@127.0.0.1:1/none';
const run = { id: 'r1', course_id: 'c1', course_run_id: '1234567', start_date: '2026-12-01', end_date: '2026-12-02', title: 'Course' };

test('a class is open until the end of its last day in Singapore', () => {
  const at = (iso: string) => new Date(iso);
  assert.equal(classHasEnded('2026-12-02', '2026-12-01', at('2026-12-02T15:59:00Z')), false, '11:59 PM SGT on the last day');
  assert.equal(classHasEnded('2026-12-02', '2026-12-01', at('2026-12-02T16:01:00Z')), true, 'the next day');
  assert.equal(classHasEnded(null, '2026-12-01', at('2026-12-02T16:01:00Z')), true, 'no end date: the start date');
  assert.equal(classHasEnded(null, null), false);
  assert.equal(classEndedMessage('2026-12-02'), 'This class ended on 2 Dec 2026, so registration is closed.');
  assert.throws(() => classEndedSql('cr; DROP'));
});

test('a past Course Run ID makes no account, no enrolment and no staff request', async (t) => {
  const db = fakeDb([], (sql) => (/FROM course_run cr/.test(sql) ? [{ ...run, ended: true }] : undefined));
  t.mock.method(pool, 'query', db.query);
  t.mock.method(pool, 'connect', async () => { throw new Error('nothing may be written'); });
  const res = fakeRes();
  await selfRegister(fakeReq({ method: 'POST', body: { fullName: 'Test Person', email: 'person@example.com', courseRunId: '1234567' } }), res);
  assert.equal(res.statusCode, 409, JSON.stringify(res.body));
  assert.equal(res.body.success, false);
  assert.match(res.body.error, /ended on 2 Dec 2026/);
  assert.ok(!db.log.some((q) => /INSERT INTO (public\.)?(app_user|enrollment|learner_signin_request)/.test(q.sql)));
});

test('a live class with the same ID is still found, and staff are not limited', async (t) => {
  t.mock.method(pool, 'query', fakeDb([], () => [{ ...run, ended: false }, { ...run, id: 'old', ended: true }]).query);
  assert.deepEqual(await findCourseRun('1234567', { enforceWindow: true }), { status: 'found', run });
  t.mock.restoreAll();
  t.mock.method(pool, 'query', fakeDb([], () => [{ ...run, ended: false }]).query);
  assert.equal((await findCourseRun('1234567', { enforceWindow: false })).status, 'found');
});

test('every public form that puts a person on a class uses the rule', () => {
  for (const f of ['lib/learner/selfEnrolment.ts', 'lib/learner/enrolmentDetailRequest.ts', 'lib/attendance/checkin.ts',
    'pages/api/public/enrolment-request.ts', 'pages/api/public/practice-exam-register.ts']) {
    assert.match(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), /selfRegistrationRule/, f);
  }
  assert.match(selfRegistrationWindowSql(), /NOT COALESCE/);
});
