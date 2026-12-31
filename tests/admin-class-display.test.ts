import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { adminClassDisplay, provisionalReason, upcomingByClass, upcomingWindow, type ClassDayEvent } from '../lib/class/adminClassDisplay';
import { upcomingDisplay } from '../lib/class/upcomingDisplay';
import { UPCOMING_LIST_DEFAULTS } from '../lib/class/classListDefaults';

const req = createRequire(__filename);
const first = '2027-01-01';
const last = '2027-01-04';
const title = 'WSQ - Quantum Computing for Beginners';
const code = 'TGS-2022017591';
const day: ClassDayEvent = {
  courseRunUuid: 'run', courseRunId: '1234', courseTitle: title, courseCode: code,
  sessionDate: first, startTime: '', endTime: '', allSessionDates: [first, last],
  classStatus: 'Pending', dayNumber: 1, numLearners: 1, hasLearners: true,
};
const run = {
  id: 'run', courseRunId: '1234', courseTitle: title, courseCode: code, classStatus: 'Pending',
  storedStatus: 'Pending', startDateText: first, endDateText: last,
  assignedTrainerLocal: '', assignedTrainerTpg: '', nextAvailableTrainer: '',
  enrolledLearners: 1, provisionalLearners: 0,
};

test('both admin views show the same classes, even when stored status and display status differ', () => {
  const { today, end } = upcomingWindow(4, new Date('2026-12-30T16:00:00Z'));
  assert.deepEqual([today, end], ['2026-12-31', '2027-01-05']);
  const calendar = adminClassDisplay([
    day, { ...day, sessionDate: last, dayNumber: 2 },
    { ...day, courseRunUuid: 'unconfirmed', classStatus: 'Unconfirmed' },
    { ...day, courseRunUuid: 'cancel', classStatus: 'Cancelled' },
    { ...day, courseRunUuid: 'train', taggedTrainers: [{ name: 'Trainer', email: null, tags: ['tpg'] }] },
    { ...day, courseRunUuid: 'empty', hasLearners: false },
    { ...day, courseRunUuid: 'outside', sessionDate: end },
    { ...day, courseRunUuid: 'tentative', hasLearners: false, tentativeBookings: [{ quantity: 1 } as any] },
    { ...day, courseRunUuid: 'matched', hasLearners: false, provisionalBookingCount: 3 },
  ], today, end);
  const days = upcomingByClass(calendar, today);
  const rows = [...days.keys()].map(id => ({ ...run, id }));
  const list = upcomingDisplay(rows, days, UPCOMING_LIST_DEFAULTS, {}).matching;
  assert.equal(calendar.length, 7);
  assert.equal(list.length, 6);
  assert.equal(upcomingDisplay(rows, days, {}, { classStatus: ['Unconfirmed'] }).matching[0].id, 'unconfirmed');
  assert.deepEqual(new Map(list.map(r => [r.id, r.classStatus])), new Map(calendar.map(d => [d.courseRunUuid, d.classStatus])));
  assert.equal(list.find(r => r.id === 'train')?.classStatus, 'Confirmed');
  assert.equal(rows.find(r => r.id === 'train')?.storedStatus, 'Pending');
  assert.equal(list.find(r => r.id === 'matched')?.provisionalLearners, 2);
  assert.equal(upcomingDisplay(rows, days, {}, { classStatus: 'Cancelled' }).matching[0].id, 'cancel');
  assert.match(provisionalReason({ linked: false, startDate: first, ambiguous: true }), /Multiple/);
  assert.match(provisionalReason({ linked: true, startDate: first }), /linked run/);
});

test('build guard rejects a fork of either admin source and changed default visibility', () => {
  const { contracts, violations } = req('../scripts/check-admin-class-display.js');
  for (const file of Object.keys(contracts)) {
    const source = readFileSync(file, 'utf8');
    assert.deepEqual(violations(file, source), [], file);
    assert.ok(violations(file, source.replace(contracts[file][0], 'alternateSource()')).length, file);
  }
});

// Run the actual handlers with the calendar and hydration queries isolated. The booking,
// cancellation and course metadata queries run against real PostgreSQL inside a rollback.
const url = process.env.REGISTRATION_TEST_URL;
test('both GETs show the Jan 1 booking once with a reason, then replace it with a matched run', { skip: !url }, async t => {
  assert.equal(new URL(url!).host, '127.0.0.1:15578');
  const db = new Client({ connectionString: url });
  await db.connect();
  t.after(async () => { await db.query('ROLLBACK'); await db.end(); });
  await db.query(`BEGIN;
    CREATE TABLE course_run_calendar_event (course_run_id uuid, google_event_id text, base_event_id text);
    CREATE TABLE course (id int, course_code text, new_course_code text, course_type text, ssg_wsq_support_to date, renewed_status text);
    CREATE TABLE course_run (id uuid, course_id int, course_run_id text, class_status text, start_date date, is_deleted boolean);
    CREATE TABLE order_intake (course_run_uuid uuid, course_code text, course_title text, start_date date,
      end_date date, buyer_name text, buyer_email text, quantity int, cancelled_at timestamp, state text, form_kind text);
    INSERT INTO course VALUES (1, 'TGS-2022017591', NULL, 'WSQ', '2026-12-19', 'Processing');
    INSERT INTO order_intake VALUES (NULL, 'TGS-2022017591', 'WSQ - Quantum Computing for Beginners',
      '2027-01-01','2027-01-04','Test','private@example.test',1,NULL,'received','personal');`);
  const id = '00000000-0000-4000-8000-000000000001';
  let scheduled = false;
  let withStorefront = false;
  const writes: string[] = [];
  // The calendar writer checks out a client. Keep its binding transaction inside the fixture rollback.
  const pool = { async connect() {
    return { release() {}, query(sql: string, args?: unknown[]) {
      if (sql === 'BEGIN') return db.query('SAVEPOINT binding');
      if (sql === 'COMMIT') return db.query('RELEASE SAVEPOINT binding');
      if (sql === 'ROLLBACK') return db.query('ROLLBACK TO SAVEPOINT binding');
      return db.query(sql, args);
    } };
  }, async query(sql: string, args?: unknown[]) {
    if (/^\s*UPDATE/i.test(sql) && !/UPDATE admin_booking_status/.test(sql)) writes.push(sql);
    if (/^\s*ALTER|FROM course_run_trainer|FROM course_session|FROM course_attendance/i.test(sql)) return { rows: [] };
    return db.query(sql, args);
  } };
  const stub = (name: string, exports: unknown) => {
    const key = req.resolve(name);
    const original = req.cache[key];
    req.cache[key] = { id: key, filename: key, loaded: true, exports } as NodeModule;
    t.after(() => { if (original) req.cache[key] = original; else delete req.cache[key]; });
  };
  const original = {
    id: 'booking-event', etag: 'v1', status: 'tentative', summary: title,
    start: { date: first }, end: { date: '2027-01-05' },
    description: 'Course Code: ' + code + '\nCourse Run ID: Pending\nStaff notes',
    hangoutLink: 'https://meet.google.com/abc-defg-hij',
    attendees: [{ email: 'existing@example.test', responseStatus: 'accepted' }],
  };
  let event: any = structuredClone(original);
  const patches: any[] = [];
  let inserts = 0;
  let calendarEnabled = true;
  let rejectPatch = false;
  const events = {
    list: async () => ({ data: { items: event && event.status !== 'cancelled' ? [event] : [] } }),
    get: async ({ eventId }: any) => {
      if (event?.id !== eventId) throw Object.assign(new Error('Expired'), { code: 410 });
      return { data: structuredClone(event) };
    },
    applyPatch: async (args: any, options: any) => {
      assert.equal(args.sendUpdates, 'none');
      assert.equal(options.headers['If-Match'], event.etag);
      assert.equal(args.eventId, event.id);
      if (rejectPatch) throw new Error('Google unavailable');
      patches.push(args.requestBody);
      event = { ...event, ...args.requestBody };
      return { data: event };
    },
    createEvent: async (args: any) => {
      assert.equal(args.sendUpdates, 'none');
      inserts++;
      event = { ...args.requestBody, etag: 'v2', status: 'confirmed', hangoutLink: original.hangoutLink };
      return { data: event };
    },
  };
  const client = { calendarId: 'fixture', calendar: { events } };
  stub('../lib/calendar/calendarGuard', { calendarWritesAllowed: () => true });
  stub('../lib/calendar/calendarClient', { getCalendarClient: async () => calendarEnabled ? client : null });
  stub('../lib/trainingPartnerIdentifiers', { getTrainingPartnerIdentifiers: async () => ({ companyAddress: 'Venue' }) });
  stub('../lib/db', { __esModule: true, default: pool });
  stub('../lib/auth/withAuth', { withAuth: (handler: unknown) => handler });
  stub('../lib/class/updateAdminClassRun', {});
  stub('../lib/ssg/mutateEnrolmentForLearner', {});
  stub('../lib/notifications/scheduleChangeEmail', {});
  stub('../lib/class/unconfirmClass', {});
  stub('../lib/class/autoCancelEmptyClasses', {});
  stub('../lib/enrolment/classMembershipTables', { ensureClassMembershipTables() {} });
  stub('../lib/calendar/calendarIndexes', { ensureCalendarIndexesSoon() {} });
  stub('../lib/storefrontClass/storefrontClassStore', { listStorefrontClasses: async () => withStorefront ? [{
    days: ['2027-01-02', '2027-01-03'], site: 'test', runId: 1, classId: 'C000001', courseCode: 'C1234',
    courseTitle: 'Storefront course', learners: [{ email: 'private@example.test' }], confirmed: false,
  }] : [] });
  stub('../lib/dbSchemaGuard', { ensureColumns: async () => {}, queryWithoutJit: async (_: unknown, sql: string, args: unknown[]) => {
    if (sql.includes('WITH all_unique_dates')) return { rows: scheduled ? [first, last].map(date => ({
      course_run_uuid: id, course_run_id: '1234', course_title: title, course_code: code,
      class_status: 'Pending', class_start_date: first, session_date: date.replaceAll('-', ''), has_learners: false,
    })) : [] };
    if (!sql.includes('WITH candidate_runs')) return { rows: [] };
    assert.deepEqual(args[0], scheduled ? [id] : []);
    return { rows: [{ classes: scheduled ? [{ id, course_run_id: '1234', course_title: title, course_code: code,
      class_status: 'Pending', start_date_text: first, end_date_text: last, enrolled_learners: 0, provisional_learners: 1 }] : [] }] };
  } });
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T04:00:00Z') });
  async function get(route: string, query: Record<string, string>) {
    const handler = req('../pages/api/admin/' + route).default;
    let result: any;
    await handler({ method: 'GET', query }, {
      setHeader() {}, status() { return this; }, json(body: any) { result = body; },
    });
    assert.equal(result?.success, true, JSON.stringify(result));
    return result.data;
  }
  const calendar = () => get('classes-by-date', { monthStart: '2026-12-31', monthEnd: '2027-01-31', includeProvisional: '1' });
  const list = (q = {}) => get('upcoming-classes', { ...UPCOMING_LIST_DEFAULTS, ...q });
  const adminEvent = (await calendar()).events[0];
  const result = await list();
  assert.equal(result.stats.totalClasses, 1);
  assert.equal(result.stats.totalPendingClasses, 1);
  const [item] = result.classes;
  assert.equal(item.displayKey, adminEvent.courseRunUuid);
  assert.equal(item.displayOnly, 'booking');
  assert.equal(item.id, '');
  assert.equal(item.courseRunId, '');
  assert.deepEqual([item.startDate, item.endDate, item.provisionalLearners], [first, last, 1]);
  assert.equal(item.pendingReason, adminEvent.pendingReason);
  assert.match(item.pendingReason, /No matching scheduled course run.*2026-12-19.*Processing/);
  assert.doesNotMatch(JSON.stringify(result), /private@example/);
  assert.equal((await list({ classStatus: 'Confirmed' })).totalCount, 0);
  assert.equal((await list({ columnFilters: '{"classStatus":["Pending","Cancelled"]}', search: 'Quantum' })).totalCount, 1);
  assert.equal((await list({ search: 'unrelated' })).totalCount, 0);
  assert.equal((await list({ page: '1', limit: '1' })).classes.length, 0);
  withStorefront = true;
  const second = await list({ limit: '1', page: '1' });
  assert.equal(second.totalCount, 2);
  assert.equal(second.classes[0].displayOnly, 'storefront');
  assert.equal(second.classes[0].courseRunId, 'C000001');
  assert.equal(second.classes[0].id, '');
  assert.doesNotMatch(JSON.stringify(second), /private@example/);
  assert.equal((await calendar()).events.length, 3);
  assert.equal((await list({ courseType: 'WSQ' })).totalCount, 1);
  assert.equal((await list({ courseType: 'Non-WSQ' })).totalCount, 1);
  assert.equal((await list({ attentionFilter: 'needsAttention' })).totalCount, 0);
  withStorefront = false;
  const { changeManualClassStatus } = req('../lib/class/classStatusService');
  const save = (expected: string, status: string, fields = {}) =>
    changeManualClassStatus({ ...item.booking, expected, status, confirmed: true, ...fields }, 'test-staff');
  assert.deepEqual(item.booking, { bookingKey: item.displayKey, startDate: first });
  assert.equal((await save('Pending', 'Confirmed')).code, 400);
  assert.equal((await save('Pending', 'Cancelled', { cancelEnrolmentsOnTpg: true })).code, 400);
  assert.equal((await save('Pending', 'Cancelled', { notify: {} })).code, 400);
  assert.equal((await save('Pending', 'Unconfirmed', { releaseTrainer: true })).code, 400);
  assert.equal((await save('Pending', 'Cancelled', { id })).code, 400);
  assert.equal((await save('Pending', 'Cancelled', { bookingKey: 'class:' + '0'.repeat(64) })).code, 409);
  const results = await Promise.all([save('Pending', 'Cancelled'), save('Pending', 'Cancelled')]);
  assert.deepEqual(results.map(x => x.code).sort(), [200, 409]);
  assert.equal(results.find(x => x.code === 200).calendar.status, 'removed');
  assert.deepEqual(patches, [{ status: 'cancelled' }]);
  assert.equal(event.status, 'cancelled');
  const { pendingFundedCalendar } = req('../lib/calendar/mmsCalendarResolution');
  const { writeBasicCalendar } = req('../lib/calendar/basicCalendarRuntime');
  const retry = await writeBasicCalendar(pendingFundedCalendar({
    courseCode: code, title, startDate: first, endDate: last, email: 'private@example.test',
  }), client);
  assert.deepEqual(retry.suppressedSessionKeys, [first]);
  assert.equal(inserts, 0);
  assert.equal((await calendar()).events[0].classStatus, 'Cancelled');
  assert.equal((await list({ classStatus: 'Pending' })).totalCount, 0);
  assert.equal((await list()).classes[0].classStatus, 'Cancelled');
  assert.equal((await save('Pending', 'Unconfirmed')).code, 409);
  const reactivated = await save('Cancelled', 'Unconfirmed');
  assert.equal(reactivated.status, 'Unconfirmed');
  assert.equal(reactivated.calendar.status, 'restored');
  assert.deepEqual(patches[1], { status: 'tentative' });
  assert.deepEqual(event, original);
  assert.equal(inserts, 0);
  assert.equal((await calendar()).events[0].classStatus, 'Unconfirmed');
  assert.equal((await list({ columnFilters: '{"classStatus":["Unconfirmed","Confirmed"]}' })).totalCount, 1);
  const synced = await save('Unconfirmed', 'Pending');
  assert.equal(synced.status, 'Pending');
  assert.equal(synced.calendar.status, 'synced');
  assert.equal(event.id, original.id);
  assert.deepEqual(event.attendees[0], original.attendees[0]);
  assert.equal(event.attendees[1].email, 'private@example.test');
  assert.equal(inserts, 0);
  assert.equal((await list()).classes[0].pendingReason, item.pendingReason);
  assert.equal((await save('Pending', 'Cancelled')).status, 'Cancelled');
  assert.equal(event.status, 'cancelled');
  event = null;
  const replacement = await save('Cancelled', 'Pending');
  assert.equal(replacement.calendar.status, 'restored');
  assert.equal(inserts, 1);
  assert.deepEqual([event.start.date, event.end.date], [first, '2027-01-05']);
  assert.equal(event.attendees[0].email, 'private@example.test');
  assert.equal((await save('Pending', 'Unconfirmed')).calendar.status, 'synced');
  assert.equal(inserts, 1);
  event.description = 'Course Code: ' + code + '\nCourse Run ID: 9999999';
  assert.equal((await save('Unconfirmed', 'Cancelled')).calendar.status, 'review');
  assert.equal(event.status, 'confirmed');
  assert.equal((await list()).classes[0].classStatus, 'Cancelled');
  calendarEnabled = false;
  assert.equal((await save('Cancelled', 'Pending')).calendar.status, 'skipped');
  calendarEnabled = true;
  event.description = original.description;
  rejectPatch = true;
  const partial = await save('Pending', 'Cancelled');
  assert.equal(partial.status, 'Cancelled');
  assert.equal(partial.calendar.status, 'review');
  assert.match(partial.messages.join(' '), /Check Google Calendar/);
  assert.equal((await db.query('SELECT state FROM order_intake')).rows[0].state, 'received');
  scheduled = true;
  assert.equal((await save('Cancelled', 'Pending')).code, 409);
  assert.equal((await calendar()).events.length, 2);
  const matched = await list();
  assert.equal(matched.totalCount, 1);
  assert.equal(matched.classes[0].id, id);
  assert.equal(matched.classes[0].classStatus, 'Pending');
  assert.equal(matched.classes[0].booking, undefined);
  assert.deepEqual(writes, []);
});
