/**
 * Trainer Payroll: a class triggers its own payroll record when it completes, and one
 * Scheduler job checks that none was missed (user rules, 2026-12-21).
 * Run: node --import tsx --test tests/wsq-payroll-rule.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CLASS_COMPLETED_GRACE_MINUTES, CLASS_DAY_END_FALLBACK, PAYROLL_RECORD_FIELDS, PAYROLL_SANITY_JOB_ID,
  REPLACED_PAYROLL_JOB_IDS, classTriggerDelayMs, comparePayrollRowsLatestFirst, wsqClassCompleted, wsqClassCompletedAtSql, wsqClassCompletedSql,
} from '../lib/payroll/wsqPayoutRule';
import { SOP_FLOW_JOBS } from '../lib/sop/sopFlowStatusRule';

const read = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('a class completes 30 minutes after its last session ends', () => {
  assert.equal(CLASS_COMPLETED_GRACE_MINUTES, 30);
  // Last session of the day ends 18:00: completed from 18:30.
  assert.equal(wsqClassCompleted('2026-12-21', new Date('2026-12-21T18:00:00+08:00'), '18:00'), false, 'attendance may still come in');
  assert.equal(wsqClassCompleted('2026-12-21', new Date('2026-12-21T18:29:00+08:00'), '18:00'), false);
  assert.equal(wsqClassCompleted('2026-12-21', new Date('2026-12-21T18:30:00+08:00'), '18:00'), true);
  // A night class ending 22:00 is not completed by the early evening.
  assert.equal(wsqClassCompleted('2026-12-21', new Date('2026-12-21T19:00:00+08:00'), '22:00'), false);
  assert.equal(wsqClassCompleted('2026-12-21', new Date('2026-12-21T22:30:00+08:00'), '22:00:00'), true);
  assert.equal(wsqClassCompleted('2026-12-22', new Date('2026-12-21T23:59:00+08:00'), '18:00'), false, 'not ended');
  assert.equal(wsqClassCompleted('2026-12-20', new Date('2026-12-21T00:05:00+08:00'), '18:00'), true);
});

test('a class with no session time on its last day completes at 11 PM, plus the grace', () => {
  assert.equal(CLASS_DAY_END_FALLBACK, '23:00');
  assert.equal(wsqClassCompleted('2026-12-21', new Date('2026-12-21T23:29:00+08:00')), false);
  assert.equal(wsqClassCompleted('2026-12-21', new Date('2026-12-21T23:30:00+08:00')), true);
  assert.equal(wsqClassCompleted('2026-12-21', new Date('2026-12-21T23:30:00+08:00'), 'evening'), true, 'an unreadable time falls back');
  assert.equal(wsqClassCompleted(null, new Date()), false);
  assert.equal(wsqClassCompleted('soon', new Date()), false);
});

test('Singapore time decides, not the server clock', () => {
  // 21 Dec 10:30 UTC is 18:30 in Singapore.
  assert.equal(wsqClassCompleted('2026-12-21', new Date('2026-12-21T10:30:00Z'), '18:00'), true);
  assert.equal(wsqClassCompleted('2026-12-21', new Date('2026-12-21T10:29:00Z'), '18:00'), false);
});

test('the SQL states the same rule and takes only a plain alias', () => {
  const at = wsqClassCompletedAtSql('cr');
  assert.match(at, /MAX\(LEFT\(pcs\.end_time, 5\)\)/, 'the latest session end');
  assert.match(at, /to_char\(cr\.end_date::date, 'YYYYMMDD'\)/, 'of the sessions on the last day, whatever the date format');
  assert.match(at, /NOT COALESCE\(pcs\.deleted, false\)/);
  assert.match(at, new RegExp(`'${CLASS_DAY_END_FALLBACK}'\\)::time`));
  assert.match(at, new RegExp(`INTERVAL '${CLASS_COMPLETED_GRACE_MINUTES} minutes'`));
  const sql = wsqClassCompletedSql('cr');
  assert.match(sql, /\(NOW\(\) AT TIME ZONE 'Asia\/Singapore'\) >= /);
  assert.throws(() => wsqClassCompletedSql('cr; DROP'));
  assert.throws(() => wsqClassCompletedAtSql('cr; DROP'));
});

test('the class trigger sleeps until the next class ends, between a minute and an hour', () => {
  assert.equal(classTriggerDelayMs(25 * 60_000), 25 * 60_000);
  assert.equal(classTriggerDelayMs(5_000), 60_000, 'classes ending together are one run');
  assert.equal(classTriggerDelayMs(9 * 3_600_000), 3_600_000, 'a class confirmed later is still seen');
  assert.equal(classTriggerDelayMs(null), 3_600_000, 'no class today: look again in an hour');
  assert.equal(classTriggerDelayMs(Number.NaN), 3_600_000);
});

test('each kind of class has its record fields', () => {
  for (const f of ['Course title', 'Course code', 'Course run ID', 'Start date', 'End date', 'Trainer', 'Trainer email', 'Trainer contact', 'Estimated payout']) {
    assert.ok(PAYROLL_RECORD_FIELDS.wsq.includes(f), `wsq: ${f}`);
    assert.ok(PAYROLL_RECORD_FIELDS.non_wsq.includes(f), `non-wsq: ${f}`);
  }
  for (const f of ['SSG enrolment', 'SSG e-attendance', 'Manual attendance']) assert.ok(PAYROLL_RECORD_FIELDS.wsq.includes(f));
  assert.ok(PAYROLL_RECORD_FIELDS.non_wsq.includes('Attendees'));
});

test('the triggers are not Scheduler jobs; the one job is the sanity check', () => {
  assert.deepEqual([...SOP_FLOW_JOBS.payroll], [PAYROLL_SANITY_JOB_ID]);
  const scheduler = read('lib/scheduler/scheduler.ts');
  assert.match(scheduler, new RegExp(`id: '${PAYROLL_SANITY_JOB_ID}'`));
  assert.match(scheduler, new RegExp(`directHandlers\\.set\\('${PAYROLL_SANITY_JOB_ID}'`));
  // The jobs the class triggers replaced must not come back (start-up deletes their rows).
  for (const id of REPLACED_PAYROLL_JOB_IDS) {
    assert.doesNotMatch(scheduler, new RegExp(`id: '${id}'`), `${id} is a Scheduler job again`);
    assert.doesNotMatch(scheduler, new RegExp(`directHandlers\\.set\\('${id}'`));
  }
  // The TMS class trigger starts with the app and is a timer, not a cron entry.
  assert.match(read('instrumentation.ts'), /startWsqClassCompletedTrigger\(\)/);
  const trigger = read('lib/payroll/wsqClassCompletedTrigger.ts');
  assert.match(trigger, /setTimeout\(/);
  assert.doesNotMatch(trigger, /node-cron|scheduler_config/);
  assert.match(trigger, /runWsqPayrollClassCompleted\(\{ dryRun: false/);
  // ai-mms tells the TMS about a completed non-WSQ class.
  assert.match(read('pages/api/external/ai-mms-class-completed.ts'), /createPayrollRowsFor\(/);
});

test('the sanity check covers both kinds of class and previews by default', () => {
  const check = read('lib/payroll/payrollSanityCheck.ts');
  assert.match(check, /runWsqPayrollClassCompleted\(/);
  assert.match(check, /runAiMmsPayrollPull\(/);
  assert.match(check, /getPayrollEnabled\(\)\) === false/, 'payroll off: nothing read or written');
  assert.match(read('pages/api/external/payroll-sanity-check.ts'), /const dryRun = body\.dryRun !== false;/);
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

test('the chart draws both triggers and the sanity check', () => {
  const chart = read('components/training-provider/financeFlowPhases.ts');
  assert.match(chart, /last session ends: payroll is triggered/);
  assert.match(chart, /it is sent to the TMS/);
  assert.match(chart, /payroll_sanity_check/);
  for (const id of REPLACED_PAYROLL_JOB_IDS) assert.doesNotMatch(chart, new RegExp(`job ${id}`));
});

test('the payroll table lists the latest class first, with the trainer email and contact', () => {
  const rows = [
    { id: 'a', end_date: '2026-12-01', start_date: '2026-12-01' },
    { id: 'b', end_date: null, start_date: null },
    { id: 'c', end_date: '2026-12-20', start_date: '2026-12-19' },
    { id: 'd', end_date: '2026-12-20', start_date: '2026-12-20' },
  ];
  assert.deepEqual([...rows].sort(comparePayrollRowsLatestFirst).map((r) => r.id), ['d', 'c', 'a', 'b']);
  const list = read('pages/api/payroll/payouts/index.ts');
  assert.match(list, /comparePayrollRowsLatestFirst\(a, b\)/);
  assert.match(list, /trainer_email:/);
  assert.match(list, /trainer_contact:/);
  const view = read('components/payroll/PayoutListView.tsx');
  assert.match(view, />Trainer Email</);
  assert.match(view, />Trainer Contact</);
});

test('Payroll can add an ad-hoc non-WSQ class that is not in ai-mms by hand', () => {
  // User rule, 2026-12-22: the button was removed on 2026-12-19 when ai-mms classes became
  // automatic, which left ad-hoc classes with no way into payroll.
  const view = read('components/payroll/PayoutListView.tsx');
  assert.match(view, /onClick=\{\(\) => setCreatingManual\(true\)\}/);
  assert.match(view, /Add Non-WSQ Class\s*<\/button>/);
  assert.match(read('components/payroll/ManualClassDialog.tsx'), /'\/api\/payroll\/manual-classes'/);
});
