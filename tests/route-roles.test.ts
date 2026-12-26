import test from 'node:test';
import assert from 'node:assert/strict';
import pool from '../lib/db';
import { bearer, fakeDb, fakeReq, fakeRes } from './helpers/fakeApi';

/** Who may call the class, enrolment, assessment and course routes. */
const users = [
  { id: 'learner1', roles: ['Learner'] }, { id: 'trainer1', roles: ['Trainer'] }, { id: 'finance1', roles: ['Finance'] },
  { id: 'dev1', roles: ['Developer'] }, { id: 'admin1', roles: ['Admin'] }, { id: 'tp1', roles: ['Training Provider'] },
];

const OFFICE = [
  'learners/search', 'enrolment/search', 'enrolment/view', 'enrolment/create', 'enrolment/update', 'enrolment/update-fees',
  'enrolments/bulk-create', 'enrolments/cancel', 'enrolments/enroll', 'enrolments/unenroll', 'enrolments/post-ssg-enrol',
  'assessments/ssg-create', 'assessments/ssg-update', 'assessments/ssg-bulk-update', 'assessments/ssg-search', 'assessments/ssg-view',
  'course-runs/search', 'course-runs/view', 'course-runs/get-course-by-run-id', 'admin/reset-trainer-invitations',
  'admin/run-trainer-panel', 'feedback-form/responses', 'virtual-meetings/create', 'calendar/search', 'analytics/dashboard',
];
const EDITORS = ['courses/create-course', 'courses/update-course', 'courses/delete', 'courses/update-image', 'courses/edit-data', 'courses/developer'];
const TEACHING = ['courses/list', 'courses/details', 'assessments/detail', 'enrolments/by-run'];

const call = async (route: string, user: string, over: any = {}) => {
  const handler = (await import(`../pages/api/${route}`)).default as any;
  const res = fakeRes();
  await (typeof handler === 'function' ? handler : handler.default)(fakeReq({ method: 'PATCH', headers: bearer(user), ...over }), res);
  return res;
};

const real = pool.query;
test.before(() => { (pool as any).query = fakeDb(users).query; });
test.after(() => { (pool as any).query = real; });

for (const [name, routes, allowed] of [
  ['back office', OFFICE, ['finance1', 'dev1', 'admin1', 'tp1']],
  ['course editors', EDITORS, ['dev1', 'admin1', 'tp1']],
  ['back office and trainers', TEACHING, ['trainer1', 'finance1', 'dev1', 'admin1', 'tp1']],
] as [string, string[], string[]][]) {
  test(`${name} routes`, async () => {
    for (const route of routes) {
      for (const u of users) {
        const { statusCode } = await call(route, u.id);
        // PATCH is no route's method: 405 means the caller got past the role check.
        assert.equal(statusCode === 403 ? 'refused' : 'allowed', allowed.includes(u.id) ? 'allowed' : 'refused', `${route} as ${u.id}: ${statusCode}`);
      }
    }
  });
}

test('own records only: courses, bookmarks, progress, roles', async () => {
  const own: [string, string, 'query' | 'body'][] = [
    ['courses/enrolled', 'userId', 'query'], ['courses/detail', 'userId', 'query'], ['courses/trainer', 'trainerId', 'query'],
    ['courses/trainer-hours', 'trainerId', 'query'], ['users/role', 'userId', 'query'], ['enrollments/index', 'userId', 'query'],
    ['bookmarks/toggle', 'userId', 'body'], ['completions/toggle', 'userId', 'body'], ['progress/update', 'userId', 'body'],
  ];
  for (const [route, field, where] of own) {
    for (const [me, whose, ok] of [['learner1', 'learner1', true], ['learner1', 'trainer1', false], ['trainer1', 'learner1', false], ['finance1', 'learner1', true], ['admin1', 'learner1', true]] as const) {
      const { statusCode } = await call(route, me, { [where]: { [field]: whose } });
      assert.equal(statusCode !== 403, ok, `${route}: ${me} for ${whose} -> ${statusCode}`);
    }
    assert.equal((await call(route, 'learner1', { [where]: { [field]: ['learner1', 'trainer1'] } })).statusCode, 403, `${route}: a list of accounts`);
  }
});

test('trainers read the session timings but do not change them', async () => {
  assert.equal((await call('admin/course-session-timing', 'trainer1', { method: 'GET' })).statusCode, 200);
  assert.equal((await call('admin/course-session-timing', 'trainer1', { method: 'DELETE', query: { courseCode: 'X' } })).statusCode, 403);
  assert.equal((await call('admin/course-session-timing', 'finance1', { method: 'POST', body: { courseCode: 'X', session_1_start_time: '09:00' } })).statusCode, 200);
  assert.equal((await call('admin/course-session-timing', 'learner1', { method: 'GET' })).statusCode, 403);
});

test('a trainer reads the SSG enrolments of assigned classes only', async () => {
  const res = await call('enrolments/by-run', 'trainer1', { method: 'GET', query: { courseRunId: '1234567' } });
  assert.equal(res.statusCode, 403);
});
