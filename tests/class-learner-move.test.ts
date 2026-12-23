import assert from 'node:assert/strict';
import test from 'node:test';
import { classBreakdownSql, classRoster } from '../lib/class/classRoster';
import { moveLearnerCalendar } from '../lib/calendar/moveLearnerCalendar';

const booked = {
  intake_id: 'group', company: true, name: 'HR Contact', email: 'hr@example.org', phone: null,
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
      { ...booked, intake_id: null, seats: 1 }],
  });
  assert.equal(enrolled.length, 1);
  assert.equal(enrolled[0].moveKey, 'enrollment/A');
  assert.deepEqual(pending.map(p => p.full_name), ['B', 'C', 'Corporate booking 1', 'Corporate booking 2', 'Corporate booking 3']);
  assert.deepEqual(pending.map(p => p.moveKey), ['enrollment/B', 'company/C', undefined, undefined, undefined]);
  assert.equal(pending[2].email, booked.email);
});

test('a single corporate seat has no learner identity, a personal order can move before enrollment', () => {
  const { pending } = classRoster([], { managed: true, pending_ids: [], official_people: null, bookings: [
    { ...booked, quantity: 1, seats: 1 }, { ...booked, company: false, quantity: 1, seats: 1, name: 'D' },
  ] });
  assert.deepEqual(pending.map(p => p.full_name), ['Corporate booking 1', 'D']);
  assert.equal(pending[1].moveKey, 'order/group');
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
