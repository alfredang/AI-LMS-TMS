import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import type { CalendarClient } from '../lib/calendar/googleCalendarWriter';

const req = createRequire(__filename);
const { violations } = req('../scripts/check-google-calendar-writer.js');
test('build rejects standalone Google Calendar writers and fabricated status work', () => {
  for (const code of [
    "google.calendar({version:'v3'})", "google['calendar'](opts)", 'calendar.events.patch({})',
    "client.events['delete'](request)", 'events?.insert(body)', 'const patch = client.events.patch', 'client.calendar.events.applyPatch({})', 'new calendar_v3.Calendar({auth})',
    "fetch('https://www.googleapis.com/calendar/v3/calendars/' + id)", 'CalendarApp.createEvent()',
    'INSERT INTO admin_calendar_status_queue VALUES (...)', 'SELECT public.queue_admin_calendar_change(...)', 'import {calendar} from "@googleapis/calendar"',
  ]) assert.ok(violations('lib/new-feature.ts', code).length, code);
  assert.deepEqual(violations('pages/api/list.ts', 'client.calendar.events.list({})'), []);
});

const url = process.env.REGISTRATION_TEST_URL;
test('only committed Admin Calendar work authorizes the scoped Google writer', { skip: !url }, async t => {
  assert.equal(new URL(url!).host, '127.0.0.1:15578');
  const db = new Client({ connectionString: url });
  await db.connect();
  t.after(async () => { await db.query('ROLLBACK'); await db.end(); });
  await db.query(`BEGIN;
    CREATE TABLE course_run(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), class_status text,
      is_deleted boolean, trainer boolean, venue text);
    CREATE FUNCTION confirm_trainer() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.trainer THEN NEW.class_status := 'Confirmed'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER trainer BEFORE UPDATE OF trainer ON course_run FOR EACH ROW EXECUTE FUNCTION confirm_trainer();`);
  const sql = readFileSync('database/migrations/storefront_class.sql', 'utf8') +
    readFileSync('database/migrations/admin_calendar_status_queue.sql', 'utf8');
  await db.query(sql);
  await db.query(sql);
  const stub = (file: string, exports: unknown) => {
    const id = req.resolve(file);
    const old = req.cache[id];
    req.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
    t.after(() => { if (old) req.cache[id] = old; else delete req.cache[id]; });
  };
  const adapter = { query: db.query.bind(db), release() {} };
  stub('../lib/db', { __esModule: true, default: { ...adapter, connect: async () => adapter,
    query: async (sql: string, args: unknown[]) => {
      if (sql.includes('FROM training_provider')) return { rows: [{ sync_google_calendar: true, google_calendar_url: 'fixture@test.invalid' }] };
      return db.query(sql, args);
    },
  } });
  let enabled = true;
  stub('../lib/calendar/calendarGuard', { calendarWritesAllowed: () => enabled });
  stub('../lib/google-auth/googleAuth', { getGoogleCredentials: async () => ({}) });
  const writes: string[] = [];
  const write = async (args: any) => { assert.equal(args.sendUpdates, 'none'); writes.push(args.eventId); return { data: {} }; };
  const { google } = req('googleapis');
  t.mock.method(google, 'calendar', () => ({ events: { get() {}, list() {}, instances() {}, patch: write, insert: write, delete: write } }));
  let leaked: CalendarClient | null = null;
  let supersede = false;
  let fail = false;
  const writer: typeof import('../lib/calendar/googleCalendarWriter') = req('../lib/calendar/googleCalendarWriter');
  const patch = (client: CalendarClient, calendarId = 'fixture@test.invalid') =>
    client.calendar.events.applyPatch({ calendarId, eventId: 'owned', sendUpdates: 'all' });
  const perform = async (id: string) => {
      assert.equal(await writer.getCalendarClient('other-run'), null);
      if (fail) throw Error('temporary failure');
      const client = await writer.getCalendarClient(id);
      assert.ok(client);
      leaked = client;
      await assert.rejects(patch(client, 'other-calendar'));
      if (supersede) await db.query("UPDATE course_run SET class_status = 'Unconfirmed'");
      await patch(client);
      return { status: 'ok' };
  };
  stub('../lib/calendar/ensureClassCalendarEvent', {
    ensureClassCalendarEvent: perform, removeClassCalendarEvents: perform, restoreClassCalendarEvents: perform,
    syncClassAttendees: async () => ({ status: 'ok' }), syncExistingCalendarCourseInfo: async () => ({ status: 'ok' }),
  });
  const projection = req('../lib/calendar/adminCalendarProjection');
  // The production instrumentation bundle resolves both modules asynchronously.
  stub('../lib/calendar/adminCalendarProjection', Promise.resolve({ ...projection, readProjection: async (c: any) => {
    if (c.class_key.startsWith('storefront:')) return projection.readProjection(c);
    if (c.saved_status === 'Pending') return null;
    return { key: c.class_key, rows: [{}], snapshot: { digest: c.saved_status, status: c.saved_status } };
  } }));
  stub('../lib/calendar/calendarDisplaySync', Promise.resolve({ syncDisplay: async (p: any) => {
    await perform(p.key);
    return { status: 'synced' };
  } }));
  const queue = async () => (await db.query('SELECT * FROM admin_calendar_status_queue')).rows;
  const id = (await db.query("INSERT INTO course_run(class_status) VALUES ('Pending') RETURNING id")).rows[0].id;
  await writer.drainCalendarStatusQueue();
  assert.equal(await writer.getCalendarClient(id), null);
  await assert.rejects(patch((await writer.getCalendarReadClient())!));
  await db.query("UPDATE course_run SET venue = 'new', class_status = 'Pending'");
  await db.query("SAVEPOINT edit; UPDATE course_run SET class_status = 'Cancelled'; ROLLBACK TO edit");
  assert.equal((await queue()).length, 0);
  await db.query("UPDATE course_run SET class_status = 'Cancelled'; UPDATE course_run SET class_status = 'Pending'");
  await writer.drainCalendarStatusQueue();
  assert.deepEqual(writes, []);
  await db.query('UPDATE course_run SET trainer = true');
  enabled = false;
  await writer.flushCalendarStatus(id);
  assert.equal((await queue())[0].attempts, 0);
  assert.deepEqual(writes, []);
  enabled = true;
  assert.equal((await queue())[0].saved_status, 'Confirmed');
  await writer.drainCalendarStatusQueue();
  await writer.flushCalendarStatus(id);
  assert.deepEqual(writes, ['owned']);
  assert.ok(leaked);
  await assert.rejects(patch(leaked));
  await db.query("UPDATE course_run SET class_status = 'Cancelled'");
  fail = true;
  await writer.drainCalendarStatusQueue();
  assert.equal((await queue())[0].attempts, 1);
  fail = false;
  await writer.drainCalendarStatusQueue();
  assert.equal(writes.length, 1, 'backoff applies to repeated triggers');
  await db.query('UPDATE admin_calendar_status_queue SET due_at = now()');
  supersede = true;
  await writer.drainCalendarStatusQueue();
  assert.equal(writes.length, 1, 'stale work cannot write');
  assert.equal((await queue())[0].saved_status, 'Unconfirmed');
  supersede = false;
  await writer.drainCalendarStatusQueue();
  assert.equal(writes.length, 2);
  await db.query(`INSERT INTO storefront_class(site,run_id,class_id,course_code,start_date,end_date,snapshot,version)
    VALUES ('sg',1,'C000001','C123',current_date,current_date,'{"confirmed":false,"days":[],"learners":[]}',1);
    UPDATE storefront_class SET snapshot = '{"confirmed":false,"venue":"new","days":[],"learners":[]}', version = 2`);
  await writer.drainCalendarStatusQueue();
  assert.equal((await queue()).length, 0);
  await db.query(`UPDATE storefront_class SET snapshot = '{"confirmed":true}'`);
  assert.equal((await queue())[0].class_key, 'storefront:sg:1');
  assert.equal((await queue())[0].saved_status, 'Confirmed');
  // The real storefront store must ignore replays, keep the original event and
  // restore its prior Google status on reopening.
  await db.query('DELETE FROM admin_calendar_status_queue');
  let googleStatus = 'tentative';
  const event = { id: 's1', etag: 'v1', extendedProperties: { private: { mmsClassId: 'C000001' } } };
  t.mock.method(google, 'calendar', () => ({ events: {
    list() {}, instances() {},
    get: async () => ({ data: { ...event, status: googleStatus } }),
    delete: async (args: any, options: any) => { assert.equal(options.headers['If-Match'], 'v1'); return write(args); },
    patch: async (args: any) => { googleStatus = args.requestBody.status; return write(args); },
  } }));
  const { saveStorefrontClass, removeStorefrontClass } = req('../lib/storefrontClass/storefrontClassStore');
  const snapshot = { site: 'sg', runId: 2, courseTitle: 'Course', mode: 1, trainer: null, classId: 'C000001', courseCode: 'C123',
    days: ['2099-03-02'], confirmed: true, cancelled: false, learners: [], eventIds: { '2099-03-02': 's1' } };
  await saveStorefrontClass({ ...snapshot, version: 1 });
  await saveStorefrontClass({ ...snapshot, version: 2, venue: 'new' });
  assert.equal(writes.length, 2);
  await saveStorefrontClass({ ...snapshot, version: 3, cancelled: true });
  assert.equal(googleStatus, 'cancelled');
  await saveStorefrontClass({ ...snapshot, version: 3, cancelled: true });
  assert.equal(writes.length, 3);
  await saveStorefrontClass({ ...snapshot, version: 4 });
  assert.equal(googleStatus, 'tentative');
  assert.equal(writes.length, 4);
  await removeStorefrontClass({ ...snapshot, version: 5, eventIds: ['unrelated'] });
  await removeStorefrontClass({ ...snapshot, version: 5, eventIds: ['unrelated'] });
  assert.deepEqual(writes.slice(4), ['s1']);
  assert.equal((await queue()).length, 0);
  await saveStorefrontClass({ ...snapshot, runId: 3, version: 1 });
  event.extendedProperties.private.mmsClassId = 'another-class';
  await removeStorefrontClass({ ...snapshot, runId: 3, version: 2, eventIds: [] });
  assert.equal(writes.length, 5, 'leave an unrelated event alone');
  assert.equal((await queue())[0].attempts, 1);
});
