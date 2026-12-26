import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mayControlScheduler, recordSchedulerAudit, safeJobError, SCHEDULER_AUDIT_TABLE_SQL, TEMPLATE_CONSTRAINT_SQL } from '../lib/scheduler/schedulerGuard';

const read = (p: string) => readFileSync(p, 'utf8');
const flat = (s: string) => s.replace(/\s+/g, ' ').replace(/;\s*/g, ';').trim();

test('a machine key may not change or run a job', () => {
  assert.equal(mayControlScheduler(undefined), false);
  assert.equal(mayControlScheduler({ isService: true }), false);
  assert.equal(mayControlScheduler({}), true);
  const api = read('pages/api/admin/scheduler.ts');
  const guard = api.indexOf('if (!mayControlScheduler(user))');
  assert.ok(guard > 0);
  for (const call of ['await updateTaskSchedule(', 'await runTaskNow(', 'await disableLegacyMmsNonfundedTasks(']) {
    assert.ok(api.indexOf(call) > guard, call);
  }
});

test('a database error never carries its text out', () => {
  const pg = Object.assign(new Error('DIAG[secret]'), { severity: 'ERROR', code: 'P0001' });
  assert.equal(safeJobError(pg), 'Database error (P0001). See the server log.');
  assert.equal(safeJobError(new Error('2 classes failed')), '2 classes failed');
  assert.match(read('lib/scheduler/scheduler.ts'), /const errorMsg = safeJobError\(err\);/);
});

test('an audit entry is bounded and never stops the request', async () => {
  const calls: any[] = [];
  await recordSchedulerAudit({ query: async (...a: any[]) => { calls.push(a); } } as any,
    { userId: 'u1', action: 'update', taskId: 't', outcome: 'refused', detail: { email_template: 'x'.repeat(5000) } });
  assert.equal(JSON.parse(calls[0][1][5]).email_template.length, 500);
  await recordSchedulerAudit({ query: async () => { throw new Error('down'); } } as any, { action: 'run', outcome: 'ok' });
});

test('the migration is the twin of the start-up SQL', () => {
  const migration = flat(read('database/migrations/harden_scheduler_config.sql'));
  assert.ok(migration.includes(flat(TEMPLATE_CONSTRAINT_SQL)));
  assert.ok(migration.includes(flat(SCHEDULER_AUDIT_TABLE_SQL)));
  assert.match(read('lib/scheduler/scheduler.ts'), /await ensureSchedulerGuards\(pool\);/);
});
