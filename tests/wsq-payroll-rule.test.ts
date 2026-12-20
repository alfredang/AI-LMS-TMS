/**
 * Trainer Payroll: two triggers, one per kind of class (user rule, 2026-12-21).
 * Run: node --import tsx --test tests/wsq-payroll-rule.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CLASS_DAY_COMPLETED_SGT_HOUR, NON_WSQ_PAYOUT_JOB_ID, PAYROLL_RECORD_FIELDS, WSQ_PAYOUT_JOB_ID,
  wsqClassCompleted, wsqClassCompletedSql,
} from '../lib/payroll/wsqPayoutRule';
import { SOP_FLOW_JOBS } from '../lib/sop/sopFlowStatusRule';

const read = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('a class completes after its last day, or on it once the class day is over', () => {
  assert.equal(wsqClassCompleted('2026-12-20', new Date('2026-12-21T00:05:00+08:00')), true);
  assert.equal(wsqClassCompleted('2026-12-21', new Date('2026-12-21T18:30:00+08:00')), false, 'still the last day');
  assert.equal(wsqClassCompleted('2026-12-21', new Date('2026-12-21T22:59:00+08:00')), false);
  assert.equal(wsqClassCompleted('2026-12-21', new Date('2026-12-21T23:35:00+08:00')), true, 'the nightly run');
  assert.equal(wsqClassCompleted('2026-12-22', new Date('2026-12-21T23:35:00+08:00')), false, 'not ended');
  assert.equal(wsqClassCompleted(null, new Date()), false);
  assert.equal(wsqClassCompleted('soon', new Date()), false);
});

test('Singapore time decides, not the server clock', () => {
  // 21 Dec 15:35 UTC is 23:35 in Singapore: the class of the 21st is over.
  assert.equal(wsqClassCompleted('2026-12-21', new Date('2026-12-21T15:35:00Z')), true);
  // 21 Dec 17:00 UTC is already the 22nd in Singapore.
  assert.equal(wsqClassCompleted('2026-12-21', new Date('2026-12-21T17:00:00Z')), true);
  assert.equal(wsqClassCompleted('2026-12-22', new Date('2026-12-21T17:00:00Z')), false);
});

test('the SQL states the same rule and takes only a plain alias', () => {
  const sql = wsqClassCompletedSql('cr');
  assert.match(sql, /cr\.end_date < \(NOW\(\) AT TIME ZONE 'Asia\/Singapore'\)::date/);
  assert.match(sql, new RegExp(`>= ${CLASS_DAY_COMPLETED_SGT_HOUR}\\b`));
  assert.throws(() => wsqClassCompletedSql('cr; DROP'));
});

test('each kind of class has its record fields', () => {
  for (const f of ['Course title', 'Course code', 'Course run ID', 'Start date', 'End date', 'Trainer', 'Estimated payout']) {
    assert.ok(PAYROLL_RECORD_FIELDS.wsq.includes(f), `wsq: ${f}`);
    assert.ok(PAYROLL_RECORD_FIELDS.non_wsq.includes(f), `non-wsq: ${f}`);
  }
  for (const f of ['SSG enrolment', 'SSG e-attendance', 'Manual attendance']) assert.ok(PAYROLL_RECORD_FIELDS.wsq.includes(f));
  assert.ok(PAYROLL_RECORD_FIELDS.non_wsq.includes('Attendees'));
});

test('both triggers are Scheduler jobs of the Trainer Payroll workflow', () => {
  assert.deepEqual([...SOP_FLOW_JOBS.payroll].sort(), [NON_WSQ_PAYOUT_JOB_ID, WSQ_PAYOUT_JOB_ID].sort());
  const scheduler = read('lib/scheduler/scheduler.ts');
  for (const id of [WSQ_PAYOUT_JOB_ID, NON_WSQ_PAYOUT_JOB_ID]) {
    assert.match(scheduler, new RegExp(`id: '${id}'`), `${id} is not a Scheduler job`);
    assert.match(scheduler, new RegExp(`directHandlers\\.set\\('${id}'`), `${id} has no handler`);
  }
  // The TMS-class run comes after the class day is over.
  assert.match(scheduler, /id: 'wsq_payroll_class_completed',[\s\S]{0,1200}cron_expression: '35 23 \* \* \*'/);
});

test('the Payout List and the job make WSQ rows through one function', () => {
  const list = read('pages/api/payroll/payouts/index.ts');
  assert.match(list, /createWsqPayoutRows\(/);
  assert.doesNotMatch(list, /INSERT INTO trainer_payout/, 'the Payout List must not insert payouts itself');
  assert.match(read('lib/payroll/wsqPayoutCreate.ts'), /wsqClassCompletedSql\('cr'\)/);
});

test('a non-WSQ row shows its ai-mms class code as the course run ID', () => {
  assert.match(read('pages/api/payroll/payouts/index.ts'), /course_run_code: m\.ai_mms_class_code \|\| null/);
});

test('the chart draws both triggers', () => {
  const chart = read('components/training-provider/financeFlowPhases.ts');
  assert.match(chart, /wsq_payroll_class_completed/);
  assert.match(chart, /ai_mms_payroll_pull/);
});
