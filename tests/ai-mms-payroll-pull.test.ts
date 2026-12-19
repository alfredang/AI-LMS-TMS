/**
 * End-to-end test of the nightly / back-fill pull (lib/payroll/aiMmsPayrollPull.ts) against a
 * THROWAWAY Postgres and a fake ai-mms HTTP server. Never run this against the .env.local
 * database. Run: TEST_PULL_DATABASE_URL=postgres://... node --import tsx --test tests/ai-mms-payroll-pull.test.ts
 * It skips itself when TEST_PULL_DATABASE_URL is not set.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const TEST_DB = process.env.TEST_PULL_DATABASE_URL || '';
const KEY = 'test-completed-key';
const PRICE_KEY = 'test-price-key';
const TRAINER_ID = '11111111-1111-4111-8111-111111111111';

// Fake ai-mms completed-classes list. Served two per page, so the pull must page through it.
const CLASSES = [
  { class_code: 'A1', course_code: 'C209', course_title: 'Adv AI', start_date: '2026-12-18', end_date: '2026-12-19', trainer_name: 'Alfred Ang', learners_attended: 5 },
  { class_code: 'B1', course_code: 'C209', course_title: 'Adv AI', start_date: '2026-12-18', end_date: '2026-12-19', trainer_name: 'Nobody Known', learners_attended: 3 },
  { class_code: 'C1', course_code: 'C209', course_title: 'Adv AI', start_date: '2026-12-18', end_date: '2026-12-19', trainer_name: 'Alfred Ang', learners_attended: 0 },
  { class_code: 'D1', course_code: 'C209', course_title: 'Adv AI', start_date: '2026-10-30', end_date: '2026-11-01', trainer_name: 'Alfred Ang', learners_attended: 4 },
  { class_code: 'E1', course_code: 'TGS-2026000001', course_title: 'WSQ course', start_date: '2026-12-18', end_date: '2026-12-19', trainer_name: 'Alfred Ang', learners_attended: 9 },
  { class_code: 'F1', course_code: 'C999', course_title: 'No price', start_date: '2026-12-18', end_date: '2026-12-19', trainer_name: 'Alfred Ang', learners_attended: 2 },
];

// Fixed "now": 20 Dec 2026, 10 AM Singapore. Window = 13 Dec to 20 Dec.
const NOW = new Date('2026-12-20T10:00:00+08:00');

let server: http.Server;
let mod: typeof import('../lib/payroll/aiMmsPayrollPull');
let flag: typeof import('../lib/payroll/featureFlag');
let pool: any;

const skipReason = TEST_DB ? undefined : 'TEST_PULL_DATABASE_URL not set (throwaway database only)';

before(async () => {
  if (!TEST_DB) return;
  server = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://fake');
    const json = (code: number, body: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (u.pathname === '/courses/api_completed_classes') {
      if (req.headers['x-api-key'] !== KEY) return json(401, { success: false });
      const page = Number(u.searchParams.get('page') || 1);
      const size = 2;
      return json(200, {
        success: true,
        classes: CLASSES.slice((page - 1) * size, page * size),
        total_pages: Math.ceil(CLASSES.length / size),
      });
    }
    if (u.pathname === '/courses/api_courses') {
      if (req.headers['x-api-key'] !== PRICE_KEY) return json(401, { success: false });
      if (u.searchParams.get('sku') === 'C209') return json(200, { data: { fee: { list_price_raw: '1200' } } });
      return json(404, { success: false });
    }
    json(404, { success: false });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as AddressInfo;

  process.env.DATABASE_URL = TEST_DB;
  process.env.AI_MMS_BASE_URL = `http://127.0.0.1:${port}`;
  process.env.AI_MMS_COMPLETED_CLASSES_KEY = KEY;
  process.env.AI_MMS_COURSE_PRICE_KEY = PRICE_KEY;

  mod = await import('../lib/payroll/aiMmsPayrollPull');
  flag = await import('../lib/payroll/featureFlag');
  pool = (await import('../lib/db')).default;
});

after(async () => {
  if (!TEST_DB) return;
  await pool?.end();
  await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(async () => {
  if (!TEST_DB) return;
  await pool.query(`DELETE FROM payroll_manual_class`);
  await pool.query(`UPDATE training_provider SET payroll_enabled = true`);
  flag.invalidatePayrollFlagCache();
});

async function codes(): Promise<string[]> {
  const r = await pool.query(`SELECT ai_mms_class_code FROM payroll_manual_class WHERE ai_mms_class_code IS NOT NULL ORDER BY 1`);
  return r.rows.map((x: any) => x.ai_mms_class_code);
}

test('nightly window creates new classes, skips zero-attendance, old and WSQ ones', { skip: skipReason }, async () => {
  const out = await mod.runAiMmsPayrollPull({ dryRun: false, now: NOW });
  assert.equal(out.status, 'ran');
  if (out.status !== 'ran') return;
  assert.equal(out.windowFrom, '2026-12-13');
  assert.equal(out.windowTo, '2026-12-20');
  assert.equal(out.fetched, 6, 'all six classes read across three pages');
  assert.equal(out.result.created, 3);
  assert.deepEqual(await codes(), ['A1', 'B1', 'F1']);
});

test('running the nightly pull again creates nothing (no duplicates)', { skip: skipReason }, async () => {
  await mod.runAiMmsPayrollPull({ dryRun: false, now: NOW });
  const again = await mod.runAiMmsPayrollPull({ dryRun: false, now: NOW });
  assert.equal(again.status === 'ran' && again.result.created, 0);
  assert.deepEqual(await codes(), ['A1', 'B1', 'F1']);
});

test('dry run reports what it would create and writes nothing', { skip: skipReason }, async () => {
  const out = await mod.runAiMmsPayrollPull({ dryRun: true, now: NOW });
  assert.equal(out.status === 'ran' && out.result.created, 0);
  assert.equal(out.status === 'ran' && out.result.rows.filter((r) => r.kind === 'create').length, 3);
  assert.deepEqual(await codes(), []);
});

test('back-fill (no lower limit) also picks up the old class', { skip: skipReason }, async () => {
  await mod.runAiMmsPayrollPull({ dryRun: false, now: NOW });
  const back = await mod.runAiMmsPayrollPull({ dryRun: false, now: NOW, lookbackDays: null });
  assert.equal(back.status === 'ran' && back.windowFrom, 'all');
  assert.equal(back.status === 'ran' && back.result.created, 1);
  assert.deepEqual(await codes(), ['A1', 'B1', 'D1', 'F1']);
});

test('payroll switched off: nothing is read or written', { skip: skipReason }, async () => {
  await pool.query(`UPDATE training_provider SET payroll_enabled = false`);
  flag.invalidatePayrollFlagCache();
  const out = await mod.runAiMmsPayrollPull({ dryRun: false, now: NOW });
  assert.equal(out.status, 'skipped');
  assert.deepEqual(await codes(), []);
});

test('missing keys: skipped, no call made', { skip: skipReason }, async () => {
  const saved = process.env.AI_MMS_COMPLETED_CLASSES_KEY;
  process.env.AI_MMS_COMPLETED_CLASSES_KEY = '';
  try {
    const out = await mod.runAiMmsPayrollPull({ dryRun: false, now: NOW });
    assert.equal(out.status, 'skipped');
  } finally {
    process.env.AI_MMS_COMPLETED_CLASSES_KEY = saved;
  }
});

test('wrong ai-mms key: the pull fails loudly and writes nothing', { skip: skipReason }, async () => {
  const saved = process.env.AI_MMS_COMPLETED_CLASSES_KEY;
  process.env.AI_MMS_COMPLETED_CLASSES_KEY = 'wrong';
  try {
    await assert.rejects(mod.runAiMmsPayrollPull({ dryRun: false, now: NOW }), /HTTP 401/);
    assert.deepEqual(await codes(), []);
  } finally {
    process.env.AI_MMS_COMPLETED_CLASSES_KEY = saved;
  }
});

test('classesEndedBetween: null lower limit keeps everything up to the upper limit', { skip: skipReason }, () => {
  const c = (end: string | null) => ({ classCode: 'x', courseCode: 'C209', courseTitle: '', startDate: null, endDate: end, trainerName: '', learnersAttended: 1 });
  const got = mod.classesEndedBetween([c('2026-01-01'), c('2026-12-20'), c('2026-12-21'), c(null)], null, '2026-12-20');
  assert.equal(got.length, 2);
});
