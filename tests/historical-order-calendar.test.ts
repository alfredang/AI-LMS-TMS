import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

test('a historical order stays calendar-only when the regular scheduler processes it again', async () => {
  const fixture = createRequire(__filename);
  const originals = new Map<string, NodeJS.Module | undefined>();
  const replace = (name: string, exports: unknown) => {
    const id = fixture.resolve(name);
    originals.set(id, fixture.cache[id]);
    fixture.cache[id] = { id, filename: id, loaded: true, exports } as NodeJS.Module;
  };
  const date = '2099-12-16';
  let row: Record<string, unknown> | undefined;
  let emailAttempts = 0;
  let calendarAttempts = 0;
  const publicationFlags: boolean[] = [];
  const db = { query: async (sql: string, args: unknown[] = []) => {
    if (sql.includes('FROM order_intake WHERE source') || sql.includes('FROM order_intake WHERE id =')) return { rows: row ? [row] : [] };
    if (sql.includes('INSERT INTO order_intake (')) {
      row = { id: 'fixture-intake', order_number: args[2], course_code: args[3], course_title: args[4],
        start_date: args[5], end_date: args[6], buyer_email: args[11], state: args[16], historical_calendar_only: args[19] };
      return { rows: [{ id: row.id }] };
    }
    if (/SELECT id FROM order_intake (oi )?WHERE cancelled_at IS NULL/.test(sql)) return { rows: row ? [{ id: row.id }] : [] };
    if (sql.includes('UPDATE order_intake SET course_run_uuid')) row!.course_run_uuid = args[1];
    else if (sql.includes('UPDATE order_intake SET calendar_result')) row!.calendar_result = JSON.parse(String(args[1]));
    else throw new Error(`Unexpected fixture query: ${sql}`);
    return { rows: [] };
  } };
  replace('../lib/db', { __esModule: true, default: db });
  replace('../lib/orderIntake/orderIntakeSchema', { ensureOrderIntakeSchema: async () => {} });
  replace('../lib/orderIntake/orderIntakeLock', { withOrderIntakeLock: async (_db: unknown, run: () => unknown) => run() });
  replace('../lib/daAutomationLock', { withDaLock: async (_db: unknown, _key: string, run: () => unknown) => run() });
  replace('../lib/orderIntake/orderIntakeSettings', { loadOrderIntakeSettings: async () => ({ enabled: true, autoCreateRun: true }) });
  replace('../lib/orderIntake/orderReviewAlert', { alertOrdersInReview: async () => ({ open: 0, sendNow: 0, email: 'nothing to report', to: null, cc: [] }) });
  replace('../lib/orderIntake/orderIntakeClass', { resolveOrderClass: async (_order: unknown, options: { autoCreateRun: boolean }) => {
    publicationFlags.push(options.autoCreateRun);
    return { status: 'found', how: 'tms', courseRunUuid: 'fixture-run', courseRunId: '123' };
  } });
  replace('../lib/orderIntake/orderIntakeEmail', { sendFormRequestEmail: async () => { emailAttempts++; }, siteUrl: () => 'https://fixture.example.test' });
  replace('../lib/learner/enrolmentDetailRequest', { getEnrolmentRunContext: async () => null });
  replace('../lib/ssg/syncRunSessions', { fetchAndSyncRunSessions: async () => {} });
  replace('../lib/calendar/basicCalendarRuntime', { loadBasicLmsClass: async () => null });
  replace('../lib/calendar/ensureClassCalendarEvent', { ensureClassCalendarEvent: async () => {
    calendarAttempts++;
    return { eventIds: ['calendar-event'] };
  } });

  const moduleId = fixture.resolve('../lib/orderIntake/orderIntake');
  try {
    const { runOrderIntake } = fixture(moduleId);
    const first = await runOrderIntake({ dryRun: false, pull: false, calendarOnly: true, orders: [{
      orderItemId: 12, orderNumber: 'fixture-order', courseCode: 'TGS-2026064710', courseTitle: 'Fixture',
      startDate: date, endDate: date, buyer: { email: 'buyer@example.test' },
    }] });
    assert.equal(first.processed, 1);
    assert.equal(row?.historical_calendar_only, true);
    assert.deepEqual(publicationFlags, [false]);
    const scheduled = await runOrderIntake({ dryRun: false, pull: false });
    assert.equal(scheduled.processed, 1);
    assert.equal(scheduled.orders[0].state, 'received');
    assert.equal(calendarAttempts, 2);
    assert.equal(emailAttempts, 0);
  } finally {
    delete fixture.cache[moduleId];
    for (const [id, module] of originals) {
      if (module) fixture.cache[id] = module;
      else delete fixture.cache[id];
    }
  }
});
