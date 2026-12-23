import assert from 'node:assert/strict';
import test from 'node:test';
import { classBreakdownSql, classRoster } from '../lib/class/classRoster';
import { moveLearnerCalendar } from '../lib/calendar/moveLearnerCalendar';
import { moveClassLearner } from '../lib/class/moveClassLearner';
import { companyOrderOnAdminCalendarSql } from '../lib/orderIntake/companyOrderCalendarRule';
import type { Pool } from 'pg';

const booked = {
  item: '45', intake_id: 'group', company: true, name: 'HR Contact', email: 'hr@example.org', phone: null,
  quantity: 4, seats: 3, people: null,
};
const local = {
  enrollment_uuid: 'A', enrolment_status: 'Confirmed', enrolment_id: 'ENR-1',
  email: 'a@example.org', full_name: 'A',
};

test('company rosters support the deployed schema with trainee_full_name only', () => {
  const sql = classBreakdownSql({ orderIntake: true, legacyReceipts: true, personalOrderLinks: true,
    companyOrderLinks: true, tentativeBookings: false });
  assert.match(sql, /a\.trainee_full_name/);
  assert.doesNotMatch(sql, /\ba\.trainee_name\b/);
});

test('pending seats use submitted names before numbered placeholders and never substitute the company contact', () => {
  const { enrolled, pending } = classRoster([local, {
    ...local, full_name: 'B', email: 'b@example.org', enrollment_uuid: 'B', enrolment_id: null,
  }], {
    managed: true, pending_ids: ['B'], official_people: [{ ref: 'ENR-1', name: 'A', email: local.email, nric: null }],
    bookings: [{ ...booked, people: [{ kind: 'company', id: 'C', name: 'C', email: 'c@example.org' }] },
      { ...booked, item: 'tentative:staff', intake_id: null, seats: 1 }],
  });
  assert.equal(enrolled.length, 1);
  assert.equal(enrolled[0].moveKey, 'enrollment/A');
  assert.deepEqual(pending.map(p => p.full_name), ['B', 'C', 'Corporate booking 1', 'Corporate booking 2', 'Corporate booking 3']);
  assert.deepEqual(pending.map(p => p.moveKey), ['enrollment/B', 'company/C', 'seat/45/3', 'seat/45/4', 'tentative/staff/4/4']);
  assert.equal(pending[2].email, booked.email);
});

test('a single corporate seat and a personal order can both move before enrollment', () => {
  const { pending } = classRoster([], { managed: true, pending_ids: [], official_people: null, bookings: [
    { ...booked, quantity: 1, seats: 1 }, { ...booked, intake_id: 'personal', company: false, quantity: 1, seats: 1, name: 'D' },
  ] });
  assert.deepEqual(pending.map(p => p.full_name), ['Corporate booking 1', 'D']);
  assert.equal(pending[0].moveKey, 'order/group');
  assert.equal(pending[1].moveKey, 'order/personal');
});

test('moving one slot preserves the other keys and the original form row on the destination', () => {
  const roster = (managed: boolean) => classRoster([], { managed, pending_ids: [], official_people: null, bookings: [
    { ...booked, away: [2] }, { ...booked, item: '46', intake_id: null, seats: 1, seat_no: 2 },
  ] }).pending;
  assert.deepEqual(roster(true).map(r => r.moveKey), ['seat/45/1', 'seat/45/3', 'seat/45/4', 'seat/46/2']);
  assert.deepEqual(roster(true).map(r => r.formSeat), [1, 3, 4, 2]);
  assert.equal(roster(true).every(r => r.corporateSeat && r.email === booked.email), true);
  assert.equal(roster(false).some(r => r.moveKey), false);
});

test('a transferred receipt keeps its seat key when its one-seat order arrives', () => {
  const { pending } = classRoster([], { managed: true, pending_ids: [], official_people: null,
    bookings: [{ ...booked, quantity: 1, seats: 1, seat_no: 1 }] });
  assert.equal(pending[0].moveKey, 'seat/45/1');
});

test('a mirrored enrollment is shown once before the account exists, and cannot move from an MMS class', () => {
  const person = { ref: 'ENR-1', name: 'A', email: local.email, nric: null };
  const { enrolled } = classRoster([], { managed: false, pending_ids: [], bookings: null, official_people: [person, person] });
  assert.equal(enrolled.length, 1);
  assert.equal(enrolled[0].moveKey, undefined);
});

const source = { id: 'old', code: '101', title: 'Testing', courseCode: 'TGS-123', start: '2027-02-01', end: '2027-02-02' };
const target = { ...source, id: 'new', code: '102', start: '2027-03-01', end: '2027-03-03' };
const move = { source, target, email: local.email, keepSourceGuest: false };

test('two pending seats can share a contact without creating or repointing an enrollment', async () => {
  const statements: string[] = [];
  const seats = new Set<number>();
  const client = {
    release() {},
    async query(sql: string, values: unknown[] = []) {
      statements.push(sql);
      if (sql.includes('FOR UPDATE OF cr')) return { rows: [source, target] };
      if (sql.includes('to_regclass')) return { rows: [{ orderIntake: true, seatMoves: true }] };
      if (sql.includes('WITH candidate_runs')) return { rows: [{
        managed: true, pending_ids: [], official_people: [], bookings: [
          { ...booked, quantity: 2, seats: 2 - seats.size, away: [...seats] },
        ],
      }] };
      if (sql.includes('INSERT INTO corporate_booking_seat')) {
        assert.deepEqual([values[0], values[2], values[3]], ['45', source.id, target.id]);
        seats.add(Number(values[1]));
      }
      return { rows: [], rowCount: 0 };
    },
  };
  const pool = { connect: async () => client } as unknown as Pool;
  const transfer = (slot: number) => moveClassLearner(pool, source.id, target.id, 'seat/45/' + slot, {
    attended: async () => assert.fail('the contact is not a learner'),
    repoint: async () => assert.fail('no enrollment to move'),
  });
  const second = await transfer(2);
  assert.equal(second.email, booked.email);
  assert.equal(second.keepSourceGuest, true);
  await assert.rejects(transfer(2), /no longer available/);
  assert.equal((await transfer(1)).keepSourceGuest, false);
  assert.deepEqual([...seats], [2, 1]);
  assert.equal(statements.filter(sql => sql === 'COMMIT').length, 2);
  assert.equal(statements.filter(sql => sql === 'ROLLBACK').length, 1);
  assert.doesNotMatch(statements.join('\n'), /UPDATE (order_intake|enrollment)|INSERT INTO (enrollment|course_attendance)/);
});

test('company calendar readiness checks each learner on their assigned run of the same course', () => {
  const sql = companyOrderOnAdminCalendarSql();
  assert.match(sql, /placed\.course_id = cr\.course_id/);
  assert.match(sql, /placed\.course_run_id = COALESCE\(NULLIF\(btrim\(ca\.course_run_id\)/);
  assert.match(sql, /e\.enrolment_status = 'Confirmed'/);
  assert.match(sql, /placed\.class_status IS DISTINCT FROM 'Cancelled'/);
});

function calendar(calls: string[]): Parameters<typeof moveLearnerCalendar>[1] {
  return {
    load: async id => ({ key: id, courseCode: target.courseCode, title: target.title, sessions: [], lmsRunId: id }),
    ensure: async (input, options) => {
      assert.equal(input.lmsRunId, 'new');
      assert.deepEqual(input.attendees, [move.email]);
      assert.equal(options.notify, false);
      calls.push('ensure');
      return { status: 'ok', created: 1, adopted: 0, kept: 0, errors: 0, eventIds: ['event'], meetLink: 'link' };
    },
    store: async () => { calls.push('store'); },
    guests: async (_, options) => {
      assert.equal(options.addOnly, true);
      calls.push('guests');
      return { status: 'ok', added: 1, removed: 0, errors: 0 };
    },
    refresh: async () => { calls.push('refresh'); },
    patch: async (id, email, op, options) => {
      assert.deepEqual([id, email, op, options.ownEventsOnly], ['old', move.email, 'remove', true]);
      calls.push('remove');
      return { status: 'ok', onDays: [] };
    },
  };
}

test('first learner creates the destination event before leaving the old one', async () => {
  const calls: string[] = [];
  assert.deepEqual(await moveLearnerCalendar(move, calendar(calls)), []);
  assert.deepEqual(calls, ['ensure', 'store', 'guests', 'refresh', 'remove']);
});

test('existing event keeps its other guests and a shared address stays on the original event', async () => {
  const calls: string[] = [];
  const services = calendar(calls);
  services.ensure = async () => ({ status: 'ok', kept: 1, created: 0, adopted: 0, errors: 0, eventIds: ['existing'] });
  assert.deepEqual(await moveLearnerCalendar({ ...move, keepSourceGuest: true }, services), []);
  assert.deepEqual(calls, ['guests', 'refresh']);
});

test('an unconfirmed destination guest never causes source removal', async () => {
  const calls: string[] = [];
  const services = calendar(calls);
  services.ensure = async () => ({ status: 'ok', kept: 0, created: 0, adopted: 0, errors: 1 });
  assert.match((await moveLearnerCalendar(move, services)).join(), /old invitation was kept/);
  assert.deepEqual(calls, []);
});

test('missing sessions use one provisional span without a class ID, and enrichment failure does not undo the move', async () => {
  const calls: string[] = [];
  const services = calendar(calls);
  services.load = async () => { throw new Error('ssg_sessions_unavailable'); };
  const ensure = services.ensure;
  services.ensure = async (input, options) => {
    assert.equal(input.sessions.length, 1);
    assert.equal(input.sessions[0].allDay, true);
    assert.equal(input.sessions[0].endDate, target.end);
    assert.equal(input.courseRunId, undefined);
    return ensure(input, options);
  };
  services.store = async () => { throw new Error('unavailable'); };
  const warnings = await moveLearnerCalendar(move, services);
  assert.equal(warnings.length, 2);
  assert.deepEqual(calls, ['ensure', 'remove']);
});
