import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { adminCalendarStatus, calendarHasLearnersSql } from '../lib/calendar/myCalendarRule';
import { pendingRegistrationSql } from '../lib/class/emptyClassRule';
import { loadStorefrontCalendarBookings, matchScheduledStorefrontBookings, provisionalStorefrontBookings } from '../lib/calendar/provisionalStorefrontBookings';

const url = process.env.REGISTRATION_TEST_URL;

test('new registrations reuse the cancelled run and restore its original Google event', { skip: !url }, async () => {
  assert.equal(new URL(url!).host, '127.0.0.1:15578', 'Only run on the disposable PostgreSQL port');
  const client = new Client({ connectionString: url });
  await client.connect();
  const db = { query: client.query.bind(client), connect: async () => ({ query: client.query.bind(client), release() {} }) };
  const req = createRequire(__filename);
  const originals = new Map<string, NodeModule | undefined>();
  function stub(name: string, exports: unknown) {
    const id = req.resolve(name);
    originals.set(id, req.cache[id]);
    req.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
  }
  try {
    await client.query('BEGIN');
    const schema = readFileSync('database/01-schema.sql', 'utf8');
    await client.query(schema.match(/CREATE TABLE public\.da_application \([\s\S]+?\n\);/)![0]);
    const intake = readFileSync('database/migrations/order_intake.sql', 'utf8');
    await client.query(intake.slice(intake.indexOf('CREATE TABLE IF NOT EXISTS order_intake ('), intake.indexOf('CREATE TABLE IF NOT EXISTS order_intake_company_submission')));
    await client.query(`
      ALTER TABLE order_intake ADD COLUMN IF NOT EXISTS enhanced_sfec boolean,
        ADD COLUMN IF NOT EXISTS funding_option text, ADD COLUMN IF NOT EXISTS payment_method text;
      CREATE TABLE course(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), course_code text, new_course_code text, course_type text, title text);
      CREATE TABLE course_code_history(course_id uuid, code text);
      CREATE TABLE course_run(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), course_id uuid, course_run_id text, class_status text,
        start_date date, end_date date, is_deleted boolean, created_at timestamptz, updated_at timestamptz);
      CREATE TABLE class_auto_cancel(course_run_id uuid, reinstated_at timestamptz);
      CREATE TABLE ssg_enrolments(course_run_id text, course_reference text, enrolment_status text);
      CREATE TABLE ssg_enrolment_record(course_run_id text, status text);
      CREATE TABLE enrollment(course_run_id uuid, raw_data jsonb, enrolment_status text);
      CREATE FUNCTION course_run_has_learners(uuid, text) RETURNS boolean LANGUAGE sql AS 'SELECT false';
      CREATE FUNCTION course_code_at(uuid, timestamptz) RETURNS text LANGUAGE sql AS 'SELECT course_code FROM course WHERE id = $1';
      CREATE TABLE course_run_calendar_cancellation(course_run_id uuid, calendar_id text, event_id text, previous_status text);
      INSERT INTO course(course_code, course_type, title) VALUES ('TGS-2024043854', 'WSQ', 'Training');
      INSERT INTO course_run(course_id, course_run_id, start_date, end_date, class_status)
        SELECT id, '12345', current_date + 1, current_date + 1, 'Cancelled' FROM course;
    `);
    await client.query(readFileSync('database/migrations/storefront_class.sql', 'utf8'));
    await client.query(readFileSync('database/migrations/admin_calendar_status_queue.sql', 'utf8'));
    const run = (await client.query('SELECT id, start_date::text AS day, (end_date + 1)::text AS until FROM course_run')).rows[0];
    const status = async () => (await client.query('SELECT class_status FROM course_run WHERE id = $1', [run.id])).rows[0].class_status;
    let google = 'cancelled';
    let patches = 0;
    const cancel = async () => {
      google = 'cancelled';
      await client.query("UPDATE course_run SET class_status = 'Cancelled'");
      // The simulated Google cancellation has already consumed this transition.
      await client.query("DELETE FROM admin_calendar_status_queue WHERE class_key = $1", [run.id]);
      await client.query("INSERT INTO course_run_calendar_cancellation VALUES ($1, 'test', 'original', 'confirmed')", [run.id]);
    };
    stub('../lib/db', { __esModule: true, default: db });
    stub('../lib/trainingPartnerIdentifiers', { getTrainingPartnerIdentifiers: async () => ({}) });
    // This fixture covers the reopen transaction. The display integration test
    // exercises the full booking and roster queries against a separate schema.
    stub('../lib/calendar/adminCalendarProjection', { readProjection: async () => ({
      rows: [{}], snapshot: { status: 'Pending' }
    }) });
    stub('../lib/calendar/calendarGuard', { calendarWritesAllowed: () => true });
    stub('../lib/calendar/calendarClient', { getCalendarClient: async () => ({ calendarId: 'test', calendar: { events: {
      get: async () => ({ data: { status: google, start: { date: run.day }, end: { date: run.until }, etag: 'v1' } }),
      applyPatch: async ({ eventId, requestBody, sendUpdates }: any) => {
        assert.equal(await status(), 'Pending');
        assert.equal(eventId, 'original');
        assert.equal(sendUpdates, 'none');
        assert.deepEqual(requestBody, { status: 'confirmed' });
        google = requestBody.status;
        patches++;
      },
    } } }) });
    stub('../lib/orderIntake/orderIntakeSchema', { ensureOrderIntakeSchema: async () => {} });
    stub('../lib/sop/workflowStop', { isStopped: async () => false });
    stub('../lib/orderIntake/orderIntakeEmail', {
      siteUrl: () => 'https://example.test', sendFormRequestEmail: async () => ({ status: 'sent', to: [], cc: [] }),
    });
    const { processOrderIntake } = req('../lib/orderIntake/orderIntake');
    await req('../lib/learner/enrolmentDetailRequest').ensureEnrolmentDetailRequestTable();
    await client.query(`
      ALTER TABLE enrolment_detail_request ADD COLUMN order_intake_id uuid;
      CREATE TABLE company_application(order_intake_id uuid, ca_cancelled_at timestamptz, course_run_id text,
        id uuid, trainee_full_name text, trainee_email text, trainee_phone text, trainee_nric text, enrolment_id text,
        auto_enrol_status text, auto_enrol_error text, created_at timestamptz);
    `);
    const { reopenForRegistration } = req('../lib/class/reopenForRegistration');
    const { importDirectApplications } = req('../pages/api/admin/upload-da-applications');
    const { findTmsClass } = req('../lib/orderIntake/orderIntakeClass');
    const settings = { enabled: true, driveParentFolderId: 'test', autoCreateRun: false };
    const course = { courseCode: 'TGS-2024043854', title: 'Training', startDate: run.day };
    for (const [item, sponsor] of ['self', 'company'].entries()) {
      await cancel();
      assert.equal((await findTmsClass(course)).status, 'none', 'ordinary lookup stays read-only and live-only');
      const { id } = (await client.query(`INSERT INTO order_intake (order_item_id, course_code, course_title, start_date, end_date,
        buyer_email, sponsorship, token) VALUES ($1, $2, $3, $4, $5, 'booking@example.test', $6, $6) RETURNING id`,
      [item + 1, course.courseCode, course.title, run.day, run.until, sponsor])).rows[0];
      await processOrderIntake(id, { dryRun: true, settings });
      assert.equal(await status(), 'Cancelled');
      const report = await processOrderIntake(id, { dryRun: false, settings });
      assert.equal(report.state, 'form_sent', JSON.stringify(report));
      assert.equal(await status(), 'Pending');
      assert.equal(google, 'confirmed');
      const bookings = await loadStorefrontCalendarBookings(db, run.day, run.until, true);
      const matches = matchScheduledStorefrontBookings(provisionalStorefrontBookings(bookings, []), [{ ...course, runUuid: run.id }]);
      assert.equal(matches.byRun.get(run.id)?.[0].count, 1);
      assert.equal(adminCalendarStatus({ classStatus: await status(), hasLearners: true, hasTrainer: false }), 'Pending');
      assert.equal((await client.query(`SELECT ${pendingRegistrationSql(true, false)} AS protected FROM course_run cr`)).rows[0].protected, true);
      await client.query("UPDATE course_run SET class_status = 'Cancelled'");
      await processOrderIntake(id, { dryRun: false, settings });
      assert.equal(await status(), 'Cancelled', 'replaying a linked order cannot undo staff cancellation');
      await client.query("UPDATE order_intake SET state = 'cancelled', cancelled_at = NOW()");
    }
    assert.equal(patches, 2);
    await cancel();
    await client.query('INSERT INTO class_auto_cancel VALUES ($1, NULL)', [run.id]);
    const application = async (applicationStatus: string, id = 'new-1') => {
      const imported = await importDirectApplications([{
        'Application ID': id, 'Course Run ID': '12345', 'Application Status': applicationStatus,
        'Trainee Email': 'applicant@example.test', 'Course Start Date': run.day,
      }], { enqueue: false, sourceSync: true });
      assert.deepEqual(imported.errors, []);
    };
    await application('Cancelled');
    assert.equal(await status(), 'Cancelled');
    await application('Confirmed (Pending payment)');
    assert.equal(await status(), 'Pending');
    const hasLearners = (await client.query(`SELECT ${calendarHasLearnersSql()} AS visible FROM course_run cr`)).rows[0].visible;
    assert.equal(adminCalendarStatus({ classStatus: await status(), hasLearners, hasTrainer: false }), 'Pending');
    assert.equal(adminCalendarStatus({ classStatus: await status(), hasLearners, hasTrainer: true }), 'Confirmed');
    assert.equal((await client.query('SELECT reinstated_at IS NOT NULL AS done FROM class_auto_cancel')).rows[0].done, true);
    await reopenForRegistration(run.id);
    assert.equal(patches, 3);
    await client.query("UPDATE course_run SET class_status = 'Cancelled'");
    await application('Confirmed (Pending payment)');
    assert.equal(await status(), 'Cancelled');
    await cancel();
    await application('Confirm application', 'new-2');
    assert.equal(await status(), 'Pending');
    assert.equal(patches, 4);
    await client.query("UPDATE course_run SET is_deleted = true, class_status = 'Cancelled'");
    await reopenForRegistration(run.id);
    assert.equal(await status(), 'Cancelled');
    await client.query("UPDATE course_run SET is_deleted = false, end_date = current_date - 2");
    await reopenForRegistration(run.id);
    assert.equal(await status(), 'Cancelled');
    await client.query("UPDATE course_run SET end_date = current_date + 1; UPDATE course SET course_code = 'C209'");
    await reopenForRegistration(run.id);
    assert.equal(await status(), 'Cancelled');
    await client.query(`UPDATE course SET course_code = 'TGS-2024043854';
      INSERT INTO course_run(course_id, course_run_id, start_date, end_date, class_status)
        SELECT id, '67890', current_date + 1, current_date + 1, 'Pending' FROM course`);
    assert.equal((await findTmsClass(course, true)).courseRunId, '67890');
    assert.equal((await findTmsClass({ ...course, externalRunId: '12345' }, true)).courseRunUuid, run.id);
    await client.query("UPDATE course_run SET class_status = 'Cancelled'");
    assert.equal((await findTmsClass(course, true)).status, 'review');
  } finally {
    for (const [id, previous] of originals) req.cache[id] = previous;
    await client.query('ROLLBACK');
    await client.end();
  }
});
