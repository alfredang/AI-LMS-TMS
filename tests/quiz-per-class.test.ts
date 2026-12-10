/**
 * Quiz per class: the answer key stays on the server until submit, a score is recorded
 * against the class the learner is in, and each class page reads its own scores.
 *
 * Handlers run against an in-memory fake of lib/db (no database, never production) and a
 * fake withAuth that takes the signed-in user from the request, using the Module._load
 * pattern of tests/mms-access-runtime.test.ts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..');
const Module = require('node:module');

type Rule = [RegExp, (params: any[]) => any[]];
let rules: Rule[] = [];
let log: Array<{ sql: string; params: any[] }> = [];
const fakePool = {
  query: async (sql: string, params: any[] = []) => {
    log.push({ sql, params });
    for (const [re, fn] of rules) {
      if (re.test(sql)) {
        const rows = fn(params);
        return { rows, rowCount: rows.length };
      }
    }
    return { rows: [], rowCount: 0 };
  },
};

function fakeWithAuth(handler: any, opts: { roles?: string[] } = {}) {
  return async (req: any, res: any) => {
    const user = req.__user;
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
    if (opts.roles?.length && !user.isService && !opts.roles.some((r) => user.roles.has(r))) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }
    req.authUser = user;
    return handler(req, res);
  };
}

const dbFile = path.join(root, 'lib/db.ts');
const withAuthFile = path.join(root, 'lib/auth/withAuth.ts');
const membershipTablesFile = path.join(root, 'lib/enrolment/classMembershipTables.ts');
const originalLoad = Module._load;
Module._load = function (name: string, parent: any, ...rest: any[]) {
  let resolved = '';
  try { resolved = Module._resolveFilename(name, parent); } catch { /* fall through */ }
  if (resolved === dbFile) return { __esModule: true, default: fakePool };
  if (resolved === withAuthFile) return { __esModule: true, withAuth: fakeWithAuth };
  if (resolved === membershipTablesFile) return { __esModule: true, ensureClassMembershipTables: async () => {} };
  return originalLoad.call(this, name, parent, ...rest);
};
test.after(() => { Module._load = originalLoad; });

const load = (rel: string) => require(path.join(root, rel)).default;

const COURSE = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';
const OTHER_RUN = '33333333-3333-4333-8333-333333333333';
const LEARNER = { id: '44444444-4444-4444-8444-444444444444', roles: new Set(['learner']) };
const OTHER_LEARNER_ID = '55555555-5555-4555-8555-555555555555';
const TRAINER = { id: '66666666-6666-4666-8666-666666666666', roles: new Set(['trainer']) };
const ADMIN = { id: '77777777-7777-4777-8777-777777777777', roles: new Set(['admin']) };

const QUIZ = {
  id: 'rl_quiz_1',
  type: 'quiz',
  topicId: 'sub-1',
  title: 'Topic 1 check',
  url: '',
  questions: [
    { id: 'q1', question: 'What does RAG add to a prompt?', options: ['Retrieved text', 'More GPUs', 'A new model'], correctIndex: 0, explanation: 'RAG retrieves passages and adds them to the prompt.' },
    { id: 'q2', question: 'Which file sets Codex project rules?', options: ['README.md', 'AGENTS.md'], correctIndex: 1, explanation: 'Codex reads AGENTS.md.' },
  ],
};
const FILE_LINK = { id: 'rl_file_1', type: 'file', topicId: 'sub-1', title: 'Slides', url: 'https://example.com/slides' };
const LINKS = [FILE_LINK, QUIZ];

function mockRes() {
  const r: any = { statusCode: 200, body: undefined, headers: {} };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: any) => { r.body = b; return r; };
  r.setHeader = (k: string, v: any) => { r.headers[k] = v; };
  r.end = () => r;
  return r;
}
async function call(rel: string, req: { method: string; user: any; query?: any; body?: any }) {
  const res = mockRes();
  await load(rel)({ method: req.method, query: req.query || {}, body: req.body, headers: {}, __user: req.user }, res);
  return res;
}
const quizColumnReady: Rule = [/information_schema\.columns[\s\S]*quiz_attempt/, () => [{ has_column: true, has_index: true }]];
const courseRow: Rule = [/FROM course WHERE id = \$1/, () => [{ resource_links: LINKS, title: 'Course', course_code: 'TGS-1' }]];
const reset = (...r: Rule[]) => { rules = [quizColumnReady, ...r]; log = []; };
const inserts = () => log.filter((q) => /INSERT INTO quiz_attempt/.test(q.sql));

// ---------------------------------------------------------------- submit-quiz

test('submit-quiz: 403 when the learner is not a member of the given class, and nothing is recorded', async () => {
  reset(courseRow, [/e\.course_run_id = \$1 AND e\.user_id = \$2/, () => []]);
  const res = await call('pages/api/courses/submit-quiz.ts', {
    method: 'POST', user: LEARNER,
    body: { userId: LEARNER.id, courseId: COURSE, quizId: QUIZ.id, courseRunId: OTHER_RUN, answers: { q1: 0, q2: 1 } },
  });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.success, false);
  assert.equal(inserts().length, 0, 'no attempt may be stored for a class the learner is not in');
  const membership = log.find((q) => /e\.course_run_id = \$1 AND e\.user_id = \$2/.test(q.sql))!;
  assert.match(membership.sql, /LOWER\(COALESCE\(e\.enrolment_status/, 'membership must use classMemberSql()');
  assert.deepEqual(membership.params, [OTHER_RUN, LEARNER.id, COURSE]);
});

test('submit-quiz: a member gets per-question correctness, the correct option and the explanation; the class is stored', async () => {
  reset(courseRow,
    [/e\.course_run_id = \$1 AND e\.user_id = \$2/, () => [{ '?column?': 1 }]],
    [/INSERT INTO quiz_attempt/, () => [{ id: 'att-1', completed_at: '2026-12-01T02:00:00Z' }]]);
  const res = await call('pages/api/courses/submit-quiz.ts', {
    method: 'POST', user: LEARNER,
    body: { userId: LEARNER.id, courseId: COURSE, quizId: QUIZ.id, courseRunId: RUN, answers: { q1: 0, q2: 0 } },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.score, 1);
  assert.equal(res.body.total, 2);
  assert.equal(res.body.courseRunId, RUN);
  assert.deepEqual(res.body.breakdown, [
    { questionId: 'q1', correct: true, correctIndex: 0, selectedIndex: 0, correctOption: 'Retrieved text', explanation: 'RAG retrieves passages and adds them to the prompt.' },
    { questionId: 'q2', correct: false, correctIndex: 1, selectedIndex: 0, correctOption: 'AGENTS.md', explanation: 'Codex reads AGENTS.md.' },
  ]);
  const ins = inserts();
  assert.equal(ins.length, 1);
  assert.match(ins[0].sql, /course_run_id/);
  assert.equal(ins[0].params[6], RUN);
  assert.equal(ins[0].params[3], 1, 'the score is the server\'s');
});

test('submit-quiz: without a class (older clients) the learner\'s current class of the course is used', async () => {
  reset(courseRow,
    [/ORDER BY \(CURRENT_DATE BETWEEN/, () => [{ id: RUN }]],
    [/INSERT INTO quiz_attempt/, () => [{ id: 'att-2', completed_at: '2026-12-01T02:00:00Z' }]]);
  const res = await call('pages/api/courses/submit-quiz.ts', {
    method: 'POST', user: LEARNER,
    body: { userId: LEARNER.id, courseId: COURSE, quizId: QUIZ.id, answers: { q1: 0, q2: 1 } },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.score, 2);
  assert.equal(inserts()[0].params[6], RUN);
});

test('submit-quiz: a learner cannot record an attempt for somebody else; a bad class id is rejected', async () => {
  reset(courseRow);
  const other = await call('pages/api/courses/submit-quiz.ts', {
    method: 'POST', user: LEARNER,
    body: { userId: OTHER_LEARNER_ID, courseId: COURSE, quizId: QUIZ.id, answers: {} },
  });
  assert.equal(other.statusCode, 403);
  const bad = await call('pages/api/courses/submit-quiz.ts', {
    method: 'POST', user: LEARNER,
    body: { userId: LEARNER.id, courseId: COURSE, quizId: QUIZ.id, courseRunId: "x' OR 1=1", answers: {} },
  });
  assert.equal(bad.statusCode, 400);
  assert.equal(inserts().length, 0);
});

// ---------------------------------------------------------------- answers absent before submit

test('quiz.ts: the learner response carries questions and options only', async () => {
  reset(courseRow);
  const res = await call('pages/api/courses/quiz.ts', {
    method: 'GET', user: LEARNER, query: { courseId: COURSE, quizId: QUIZ.id, courseRunId: RUN },
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.quiz.questions[1], { id: 'q2', question: 'Which file sets Codex project rules?', options: ['README.md', 'AGENTS.md'] });
  const text = JSON.stringify(res.body);
  assert.doesNotMatch(text, /correctIndex/);
  assert.doesNotMatch(text, /explanation|Codex reads AGENTS/);
  const prev = log.find((q) => /FROM quiz_attempt/.test(q.sql))!;
  assert.match(prev.sql, /course_run_id = \$4/, 'the last score is the one from this class');
  assert.equal(prev.params[3], RUN);
});

test('quiz.ts: the trainer tally counts only the given class', async () => {
  reset(courseRow, [/COUNT\(\*\)::int AS attempts/, () => [{ attempts: 3, learners: 2, average: 75 }]]);
  const res = await call('pages/api/courses/quiz.ts', {
    method: 'GET', user: TRAINER, query: { courseId: COURSE, quizId: QUIZ.id, tally: '1', courseRunId: RUN },
  });
  assert.equal(res.statusCode, 200);
  const t = log.find((q) => /COUNT\(\*\)::int AS attempts/.test(q.sql))!;
  assert.equal((t.sql.match(/course_run_id = \$3/g) || []).length, 2, 'both the count and the average are scoped');
  assert.deepEqual(t.params, [COURSE, QUIZ.id, RUN]);
  const learnerTally = await call('pages/api/courses/quiz.ts', {
    method: 'GET', user: LEARNER, query: { courseId: COURSE, quizId: QUIZ.id, tally: '1' },
  });
  assert.equal(learnerTally.statusCode, 403);
});

test('detail.ts: the learner class view has no answer key or explanations; other links are untouched', async () => {
  reset([/SELECT\s+c\.title/, () => [{ title: 'Course', course_code: 'TGS-1', course_run_id: '1361797', course_run_uuid: RUN, resource_links: LINKS }]]);
  const res = await call('pages/api/courses/detail.ts', {
    method: 'GET', user: LEARNER, query: { userId: LEARNER.id, courseId: COURSE, courseRunId: RUN },
  });
  assert.equal(res.statusCode, 200);
  const links = res.body.data.resourceLinks;
  assert.deepEqual(links[0], FILE_LINK);
  assert.equal(links[1].questions.length, 2);
  assert.doesNotMatch(JSON.stringify(links), /correctIndex|explanation/);
});

test('quizLinksFor: the course editor (non-learner roles) keeps the answer key; a learner-only caller does not', () => {
  const { quizLinksFor, canSeeQuizAnswers } = require(path.join(root, 'lib/quiz/quizRules.ts'));
  assert.equal(quizLinksFor(ADMIN, LINKS), LINKS);
  assert.equal(quizLinksFor(TRAINER, LINKS)[1].questions[0].correctIndex, 0);
  assert.equal(quizLinksFor({ id: 'svc', roles: new Set(), isService: true }, LINKS), LINKS);
  assert.equal(quizLinksFor(LEARNER, LINKS)[1].questions[0].correctIndex, undefined);
  assert.equal(canSeeQuizAnswers({ id: 'x', roles: new Set(['learner', 'trainer']) }), true);
  assert.equal(canSeeQuizAnswers(null), false);
  // edit-data / developer-course-detail / trainer-detail all route resource_links through it.
  for (const f of ['edit-data', 'developer-course-detail', 'trainer-detail']) {
    const src = fs.readFileSync(path.join(root, `pages/api/courses/${f}.ts`), 'utf8');
    assert.match(src, /resourceLinks: quizLinksFor\(\(req as AuthedApiRequest\)\.authUser, /, f);
  }
});

// ---------------------------------------------------------------- quiz-attempts

test('quiz-attempts: a learner may read only their own attempts; trainers keep access', async () => {
  reset([/FROM quiz_attempt/, () => [{ id: 'a1', quiz_id: QUIZ.id, course_run_id: RUN, score: 2, total: 2 }]]);
  const other = await call('pages/api/courses/quiz-attempts.ts', {
    method: 'GET', user: LEARNER, query: { userId: OTHER_LEARNER_ID, courseId: COURSE },
  });
  assert.equal(other.statusCode, 403);
  assert.equal(log.filter((q) => /FROM quiz_attempt/.test(q.sql)).length, 0);

  const own = await call('pages/api/courses/quiz-attempts.ts', {
    method: 'GET', user: LEARNER, query: { userId: LEARNER.id, courseId: COURSE, courseRunId: RUN },
  });
  assert.equal(own.statusCode, 200);
  const q = log.find((l) => /FROM quiz_attempt/.test(l.sql))!;
  assert.match(q.sql, /course_run_id = \$3/);
  assert.deepEqual(q.params, [LEARNER.id, COURSE, RUN]);

  const trainer = await call('pages/api/courses/quiz-attempts.ts', {
    method: 'GET', user: TRAINER, query: { userId: OTHER_LEARNER_ID, courseId: COURSE },
  });
  assert.equal(trainer.statusCode, 200);
});

// ---------------------------------------------------------------- class-quiz-results

const resultRules = (): Rule[] => [
  [/FROM course_run cr JOIN course c ON c\.id = cr\.course_id/, () => [{ course_run_id: '1361797', course_id: COURSE, title: 'Course', resource_links: LINKS }]],
  [/FROM learning_unit lu JOIN subtopic s/, () => [{ id: 'sub-1', topic: 'Topic 1: OpenAI LLM' }]],
  [/SELECT DISTINCT ON \(e\.user_id\)/, () => [{ user_id: LEARNER.id, name: 'Zara Tan' }, { user_id: OTHER_LEARNER_ID, name: 'Adam Lim' }]],
  [/GROUP BY user_id, quiz_id/, () => [{ user_id: LEARNER.id, quiz_id: QUIZ.id, attempts: 2, best_score: 2, best_total: 2, last_score: 1, last_total: 2, last_at: '2026-12-01T03:00:00Z' }]],
];

test('class-quiz-results: learners are refused, and so is a trainer not assigned to the class', async () => {
  reset(...resultRules(), [/FROM course_run cr\s+WHERE cr\.id::text = \$2/, () => []]);
  const learner = await call('pages/api/trainer/class-quiz-results.ts', { method: 'GET', user: LEARNER, query: { courseRunUuid: RUN } });
  assert.equal(learner.statusCode, 403);
  const trainer = await call('pages/api/trainer/class-quiz-results.ts', { method: 'GET', user: TRAINER, query: { courseRunUuid: RUN } });
  assert.equal(trainer.statusCode, 403);
  assert.equal(log.filter((q) => /FROM quiz_attempt/.test(q.sql)).length, 0, 'no scores read for a refused caller');
});

test('class-quiz-results: an assigned trainer or staff gets learners x quizzes for this class only', async () => {
  reset(...resultRules(), [/FROM course_run cr\s+WHERE cr\.id::text = \$2/, () => [{ '?column?': 1 }]]);
  const res = await call('pages/api/trainer/class-quiz-results.ts', { method: 'GET', user: TRAINER, query: { courseRunUuid: RUN } });
  assert.equal(res.statusCode, 200);
  const d = res.body.data;
  assert.deepEqual(d.quizzes, [{ id: QUIZ.id, title: 'Topic 1 check', topic: 'Topic 1: OpenAI LLM', questionCount: 2, removed: false }]);
  assert.deepEqual(d.learners.map((l: any) => l.name), ['Adam Lim', 'Zara Tan']);
  assert.deepEqual(d.learners[0].results, {}, 'not attempted');
  assert.deepEqual(d.learners[1].results[QUIZ.id], { bestScore: 2, bestTotal: 2, lastScore: 1, lastTotal: 2, attempts: 2, lastAt: '2026-12-01T03:00:00Z' });
  const roster = log.find((q) => /SELECT DISTINCT ON \(e\.user_id\)/.test(q.sql))!;
  assert.match(roster.sql, /LOWER\(COALESCE\(e\.enrolment_status/, 'roster must use classMemberSql()');
  const scores = log.find((q) => /GROUP BY user_id, quiz_id/.test(q.sql))!;
  assert.match(scores.sql, /WHERE course_run_id = \$1/);
  assert.deepEqual(scores.params, [RUN]);

  const admin = await call('pages/api/trainer/class-quiz-results.ts', { method: 'GET', user: ADMIN, query: { courseRunUuid: RUN } });
  assert.equal(admin.statusCode, 200);
});

// ---------------------------------------------------------------- migration

test('migration adds a nullable uuid course_run_id and the (course_run_id, quiz_id) index idempotently', () => {
  const sql = fs.readFileSync(path.join(root, 'database/migrations/add_quiz_attempt_course_run_id.sql'), 'utf8');
  assert.match(sql, /ALTER TABLE public\.quiz_attempt ADD COLUMN IF NOT EXISTS course_run_id uuid;/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_quiz_attempt_run_quiz\s+ON public\.quiz_attempt \(course_run_id, quiz_id\);/);
  assert.doesNotMatch(sql, /REFERENCES|NOT NULL|DROP/i);
});
