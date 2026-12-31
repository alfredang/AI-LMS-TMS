import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';

const url = process.env.REGISTRATION_TEST_URL;
test('manual status writes respect the real PostgreSQL confirmation and trainer triggers', { skip: !url }, async t => {
  assert.equal(new URL(url!).host, '127.0.0.1:15578', 'Disposable PostgreSQL only');
  const db = new Client({ connectionString: url });
  await db.connect();
  t.after(async () => { await db.query('ROLLBACK'); await db.end(); });
  await db.query('BEGIN');
  const schema = readFileSync('database/01-schema.sql', 'utf8');
  await db.query(schema.match(/CREATE TYPE public\.class_status AS ENUM \([\s\S]*?\);/)![0]);
  await db.query(`
    CREATE TABLE course_run(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), course_run_id text,
      class_status class_status, start_date date, end_date date, updated_at timestamptz, is_deleted boolean,
      assigned_trainer_id uuid, assigned_trainer_name text, tpg_assigned_trainer_id uuid, tpg_assigned_trainer_name text,
      class_type text, virtual_meeting_link text, virtual_meeting_host_link text, virtual_meeting_provider text);
    CREATE TABLE course_run_trainer(course_run_id uuid);
    CREATE TABLE enrollment(course_run_id uuid);
    CREATE FUNCTION course_run_has_learners(uuid, text) RETURNS boolean LANGUAGE sql AS
      'SELECT EXISTS (SELECT FROM enrollment WHERE course_run_id = $1)';
    CREATE FUNCTION apply_course_default_trainer_to_run(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
  `);
  await db.query(readFileSync('database/migrations/confirmed_class_needs_trainer.sql', 'utf8'));
  await db.query(`CREATE TRIGGER learner_change AFTER INSERT OR DELETE ON enrollment
    FOR EACH ROW EXECUTE FUNCTION public.course_run_confirm_on_learner()`);
  const id = (await db.query(`INSERT INTO course_run(course_run_id, class_status, start_date)
    VALUES ('456', 'Pending', CURRENT_DATE + 2) RETURNING id`)).rows[0].id;
  const req = createRequire(__filename);
  function stub(name: string, exports: unknown) {
    const key = req.resolve(name);
    const original = req.cache[key];
    req.cache[key] = { id: key, filename: key, loaded: true, exports } as NodeModule;
    t.after(() => { if (original) req.cache[key] = original; else delete req.cache[key]; });
  }
  let restored = 0;
  stub('../lib/db', { __esModule: true, default: db });
  stub('../lib/class/autoCancelEmptyClasses', { forgetAutoCancel() {} });
  stub('../lib/calendar/triggerClassCalendarSync', { syncClassCalendarWithReport() { return { status: 'ok' }; } });
  stub('../lib/calendar/ensureClassCalendarEvent', { restoreClassCalendarEvents() { restored++; return { status: 'restored' }; } });
  stub('../lib/ssg/mutateEnrolmentForLearner', {});
  stub('../lib/class/unconfirmClass', {});
  stub('../lib/notifications/scheduleChangeEmail', {});
  const { changeManualClassStatus } = req('../lib/class/classStatusService');
  const save = (expected: string, status: string) => changeManualClassStatus({ id, expected, status, confirmed: true }, 'tester');
  const read = async () => (await db.query('SELECT class_status FROM course_run WHERE id = $1', [id])).rows[0].class_status;
  for (const ref of [null, '  ', 'STAGED-123']) {
    await db.query('UPDATE course_run SET course_run_id = $1 WHERE id = $2', [ref, id]);
    assert.equal((await save('Pending', 'Confirmed')).code, 409);
    assert.equal(await read(), 'Pending');
  }
  await db.query("UPDATE course_run SET course_run_id = '456' WHERE id = $1", [id]);
  assert.equal((await save('Pending', 'Confirmed')).status, 'Pending');
  await db.query('INSERT INTO enrollment VALUES ($1)', [id]);
  assert.equal(await read(), 'Pending');
  await db.query('INSERT INTO course_run_trainer VALUES ($1)', [id]);
  assert.equal(await read(), 'Confirmed');
  assert.equal((await save('Pending', 'Cancelled')).code, 409);
  assert.equal((await save('Confirmed', 'Cancelled')).status, 'Cancelled');
  await db.query('DELETE FROM course_run_trainer WHERE course_run_id = $1', [id]);
  assert.equal(await read(), 'Cancelled');
  assert.equal((await save('Cancelled', 'Confirmed')).status, 'Pending');
  assert.equal(restored, 1);
  await db.query('INSERT INTO course_run_trainer VALUES ($1)', [id]);
  assert.equal(await read(), 'Confirmed');
  await db.query('DELETE FROM enrollment WHERE course_run_id = $1', [id]);
  assert.equal(await read(), 'Pending');
});
