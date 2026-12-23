import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { loadStorefrontCalendarBookings, matchScheduledStorefrontBookings, provisionalStorefrontBookings, type StorefrontBookingRow } from '../lib/calendar/provisionalStorefrontBookings';

const booking: StorefrontBookingRow = {
  runUuid: null, courseCode: 'TGS-2024045221', title: 'Robot Operating System',
  startDate: '2026-12-28', endDate: '2026-12-31', buyerName: null, buyerEmail: null,
};

test('linked and unlinked bookings remain one visible span without requiring buyer contact details', () => {
  const groups = provisionalStorefrontBookings([
    { ...booking, endDate: '2026-12-30' },
    { ...booking, runUuid: 'run-1', buyerName: 'Booking contact', buyerEmail: 'BUYER@example.com' },
    { ...booking, title: 'WSQ - Robot Operating System', buyerEmail: 'buyer@example.com' },
  ], []);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, 3);
  assert.equal(groups[0].endDate, '2026-12-31');
  assert.equal(groups[0].contacts.size, 1);
  assert.equal(provisionalStorefrontBookings([booking], [])[0].count, 1);
});

test('a matching scheduled class represents the booking, including a run that uses a renewed course code', () => {
  const scheduled = { runUuid: 'run-1', courseCode: 'TGS-old', renewalCode: booking.courseCode,
    title: booking.title, startDate: booking.startDate };
  assert.deepEqual(provisionalStorefrontBookings([booking], [scheduled]), []);
  const linked = { ...booking, runUuid: 'run-1' };
  assert.deepEqual(provisionalStorefrontBookings([linked], [{ ...scheduled, title: 'Updated title' }]), []);
  assert.equal(provisionalStorefrontBookings([linked], [{ ...scheduled, startDate: '2026-12-27' }]).length, 1);
});

test('booking queries exclude cancellations and keep buyer contacts out of feed reads', async () => {
  const queries: Array<{ sql: string; params?: string[] }> = [];
  const db = { query: async (sql: string, params?: string[]) => {
    queries.push({ sql, params });
    return { rows: sql.includes('to_regclass') ? [{ orderIntake: true }] : [booking] };
  } } as Pick<Pool, 'query'>;
  assert.deepEqual(await loadStorefrontCalendarBookings(db, '2026-12-28', '2027-01-04'), [booking]);
  assert.deepEqual(queries[1].params, ['2026-12-28', '2027-01-04']);
  assert.match(queries[1].sql, /cancelled_at IS NULL AND state <> 'cancelled'/);
  assert.match(queries[1].sql, /LIKE 'TGS-%'/);
  assert.doesNotMatch(queries[1].sql, /course_run_uuid IS NULL|buyer_name|buyer_email/);
  await loadStorefrontCalendarBookings(db, '2026-12-28', '2027-01-04', true);
  assert.match(queries[3].sql, /buyer_email AS "buyerEmail"/);
  assert.doesNotMatch(queries[1].sql, /FROM course_run/);
  assert.match(queries[3].sql, /cr\.start_date = booking\.start_date/);
  assert.match(queries[3].sql, /cr\.class_status = 'Cancelled'/);
});

test('booking groups preserve an explicit cancelled run link without guessing between runs', () => {
  const linked = { ...booking, runUuid: 'cancelled-run', cancelledRunId: '1361263' };
  const [group] = provisionalStorefrontBookings([linked, { ...booking, runUuid: null }], []);
  assert.deepEqual([...group.linkedRuns], [['cancelled-run', '1361263']]);
  const [ambiguous] = provisionalStorefrontBookings([linked, { ...booking, runUuid: 'another-run' }], []);
  assert.deepEqual([...ambiguous.linkedRuns], [['cancelled-run', '1361263'], ['another-run', null]]);
});

test('a booking without an enrolled learner uses its linked scheduled run or a unique class match', () => {
  const scheduled = { ...booking, runUuid: 'run-1' };
  const duplicate = { ...scheduled, runUuid: 'run-2' };
  const unlinked = provisionalStorefrontBookings([booking], []);
  const linked = provisionalStorefrontBookings([{ ...booking, runUuid: 'run-2' }], []);
  assert.equal(matchScheduledStorefrontBookings(unlinked, [scheduled, scheduled]).byRun.get('run-1')?.[0].count, 1);
  assert.equal(matchScheduledStorefrontBookings(unlinked, [scheduled, duplicate]).unmatched.length, 1);
  assert.equal(matchScheduledStorefrontBookings(linked, [scheduled, duplicate]).byRun.get('run-2')?.[0].count, 1);
  assert.equal(matchScheduledStorefrontBookings(linked, [scheduled]).unmatched.length, 1);
});
