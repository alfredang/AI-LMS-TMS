/** User request, 2027-01-02: "fix the calendar and invitation gaps". The database side of it. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { newClassesToInviteSql } from '../lib/trainers/newClassInviteRule';

const url = process.env.REGISTRATION_TEST_URL;
const req = createRequire(__filename);
test('re-check of one class, the class Meet link, and the next trainer after a withdrawal', { skip: !url }, async t => {
  assert.equal(new URL(url!).host, '127.0.0.1:15578');
  const db = new Client({ connectionString: url });
  await db.connect();
  t.after(async () => { await db.query('ROLLBACK'); await db.end(); });
  await db.query(`BEGIN;
    CREATE TYPE class_state AS ENUM ('Pending','Confirmed','Cancelled','Unconfirmed');
    CREATE TABLE course(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text, course_type text, course_code text, new_course_code text);
    CREATE TABLE course_run(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), course_id uuid, course_run_id text, start_date date, end_date date,
      class_status class_state DEFAULT 'Pending', is_deleted boolean, trainer boolean NOT NULL DEFAULT false, invitation_paused boolean, exhausted_alert_sent_at timestamptz,
      virtual_meeting_link text, virtual_meeting_provider text, virtual_meeting_synced_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now() - interval '60 days', updated_at timestamptz NOT NULL DEFAULT now() - interval '1 day');
    CREATE TABLE course_session(course_run_id uuid, deleted boolean, start_date text);
    CREATE TABLE enrollment(course_run_id uuid, enrolment_status text, created_at timestamptz NOT NULL DEFAULT now() - interval '40 days');
    CREATE TABLE ssg_enrolment_record(course_run_id text, status text, created_at timestamptz NOT NULL DEFAULT now() - interval '40 days');
    CREATE TABLE trainer_invitation(course_run_id uuid, status text, sent_at timestamptz, responded_at timestamptz, updated_at timestamptz);
    INSERT INTO course(title,course_type,course_code) VALUES ('Training','WSQ','TGS-20990001');`);
  const sql = readFileSync('database/migrations/storefront_class.sql', 'utf8') + readFileSync('database/migrations/admin_calendar_status_queue.sql', 'utf8');
  await db.query(sql);
  await db.query(sql);
  const id = req.resolve('../lib/db');
  req.cache[id] = { id, filename: id, loaded: true, exports: { __esModule: true, default: { query: db.query.bind(db) } } } as NodeModule;
  t.after(() => { delete req.cache[id]; });
  let n = 90000;
  const run = async (extra: Record<string, unknown> = {}) => {
    const values = { course_run_id: String(++n), start_date: '2099-01-10', end_date: '2099-01-11', ...extra };
    const keys = Object.keys(values);
    return (await db.query(`INSERT INTO course_run(course_id,${keys}) SELECT id,${keys.map((_, i) => '$' + (i + 1))} FROM course RETURNING id,course_run_id`, Object.values(values))).rows[0] as { id: string; course_run_id: string };
  };
  const queue = async () => (await db.query('SELECT * FROM admin_calendar_status_queue')).rows;
  const clear = () => db.query('DELETE FROM admin_calendar_status_queue');

  // Re-check.
  const { requestCalendarRecheck, readCalendarCheck } = req('../lib/calendar/calendarRecheck') as typeof import('../lib/calendar/calendarRecheck');
  const a = await run({ class_status: 'Confirmed' });
  await clear();
  await db.query(`INSERT INTO admin_calendar_applied(class_key,snapshot) VALUES ($1,'{"digest":"x","guests":["kept@example.test"],"status":"Confirmed"}')`, [a.id]);
  assert.equal((await readCalendarCheck(a.id)).state, 'ok');
  assert.deepEqual(await requestCalendarRecheck(a.id, 'staff'), { ok: true });
  const [row, ...others] = await queue();
  assert.equal(others.length, 0, 'one class only');
  assert.deepEqual([row.class_key, row.previous_status, row.saved_status, row.membership_change, row.details_changed], [a.id, 'Confirmed', 'Confirmed', false, true]);
  assert.deepEqual((await db.query('SELECT snapshot FROM admin_calendar_applied')).rows[0].snapshot, { guests: ['kept@example.test'], status: 'Confirmed' });
  assert.equal((await readCalendarCheck(a.id)).state, 'waiting');
  const again = await requestCalendarRecheck(a.id, 'staff');
  assert.equal(!again.ok && again.status, 429);
  await db.query("UPDATE admin_calendar_status_queue SET attempts=4, last_result='mapped_identity_conflict'");
  assert.equal((await readCalendarCheck(a.id)).state, 'failed');
  await db.query("UPDATE admin_calendar_recheck SET requested_at = now() - interval '5 minutes'");
  assert.equal((await requestCalendarRecheck(a.id, 'staff')).ok, true);
  assert.equal((await queue())[0].attempts, 0, 'a stuck class is tried again');
  await clear();
  for (const extra of [{ class_status: 'Cancelled' }, { is_deleted: true }, { start_date: '2020-01-01', end_date: '2020-01-02' }]) {
    const closed = await run(extra);
    await clear();
    const answer = await requestCalendarRecheck(closed.id, 'staff');
    assert.equal(!answer.ok && answer.status, 409);
    assert.equal((await queue()).length, 0);
  }

  // The class's Meet link is its event's room.
  const { storeClassMeetLink } = req('../lib/calendar/ensureClassCalendarEvent') as typeof import('../lib/calendar/ensureClassCalendarEvent');
  const today = (await db.query("SELECT to_char(now() AT TIME ZONE 'Asia/Singapore','YYYY-MM-DD') d")).rows[0].d as string;
  const room = 'https://meet.google.com/new-room-abc', old = 'https://meet.google.com/old-room-abc';
  const link = async (extra: Record<string, unknown>, session?: string) => {
    const r = await run(extra);
    if (session) await db.query('INSERT INTO course_session VALUES ($1,false,$2)', [r.id, session.replace(/-/g, '')]);
    await storeClassMeetLink(r.id, room);
    return (await db.query('SELECT virtual_meeting_link l FROM course_run WHERE id=$1', [r.id])).rows[0].l;
  };
  assert.equal(await link({}), room);
  assert.equal(await link({ virtual_meeting_link: old }), room, 'the room of a cancelled event is replaced');
  assert.equal(await link({ virtual_meeting_link: room + '?authuser=0' }), room + '?authuser=0');
  assert.equal(await link({ virtual_meeting_link: 'https://zoom.us/j/1' }), 'https://zoom.us/j/1');
  assert.equal(await link({ virtual_meeting_link: old, start_date: today }), old, 'never on a class day');
  assert.equal(await link({ virtual_meeting_link: old, start_date: '2020-01-01' }, today), old, 'nor on a later day of the class');
  assert.equal(await link({ virtual_meeting_link: old, start_date: '2020-01-01' }, '2099-01-11'), room, 'between two class days');

  // The next trainer after a withdrawal.
  const invited = async (extra: Record<string, unknown>, invitations: [string, string][], learner = 'Confirmed') => {
    const r = await run(extra);
    if (learner) await db.query('INSERT INTO ssg_enrolment_record(course_run_id,status) VALUES ($1,$2)', [r.course_run_id, learner]);
    for (const [status, age] of invitations) await db.query(
      `INSERT INTO trainer_invitation VALUES ($1,$2,now()-interval '3 days',NULL,now()-$3::interval)`, [r.id, status, age]);
    return (await db.query(newClassesToInviteSql('cr.trainer'))).rows.some(x => x.course_run_id === r.course_run_id);
  };
  assert.equal(await invited({}, [['accepted', '1 hour']]), true, 'the trainer who accepted was taken off');
  assert.equal(await invited({}, [['declined', '2 days'], ['cancelled', '1 hour']]), true);
  assert.equal(await invited({ class_status: 'Unconfirmed' }, [['superseded', '1 hour']]), true);
  assert.equal(await invited({}, [['cancelled', '1 hour'], ['pending', '2 days']]), false, 'a trainer has yet to answer');
  assert.equal(await invited({}, [['cancelled', '5 minutes']]), false, 'staff may be putting another trainer on');
  assert.equal(await invited({ updated_at: new Date() }, [['accepted', '1 hour']]), false);
  assert.equal(await invited({ trainer: true }, [['accepted', '1 hour']]), false);
  assert.equal(await invited({ invitation_paused: true }, [['cancelled', '1 hour']]), false);
  assert.equal(await invited({ exhausted_alert_sent_at: new Date() }, [['declined', '1 hour']]), false, 'staff were told nobody is left');
  assert.equal(await invited({}, [['accepted', '1 hour']], 'Cancelled'), false, 'no learner, no trainer');
  assert.equal(await invited({}, [], 'Confirmed'), false, 'an old class never invited is not a burst');
  assert.equal(await invited({ created_at: new Date() }, [], 'Confirmed'), true, 'a new class is');
});
