import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';

const url = process.env.REGISTRATION_TEST_URL;
const req = createRequire(__filename);
test('saved Admin Calendar changes drive a single event through booking, roster, trainer, move and withdrawal', { skip: !url }, async t => {
  assert.equal(new URL(url!).host,'127.0.0.1:15578');
  const db = new Client({ connectionString: url });
  await db.connect();
  t.after(async () => { await db.query('ROLLBACK'); await db.end(); });
  await db.query(`BEGIN;
    CREATE TABLE course(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text, course_type text,
      course_code text,new_course_code text,trainers_list text,ssg_wsq_support_to date,renewed_status text);
    CREATE TABLE course_run(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), course_id uuid,course_run_id text,
      start_date date,end_date date,created_at timestamptz,class_status text DEFAULT 'Pending',is_deleted boolean DEFAULT false,
      class_type text DEFAULT 'Physical', invitation_paused boolean,invitation_replies_blocked boolean,
      assigned_trainer_id uuid,tpg_assigned_trainer_id text,assigned_trainer_name text, assigned_trainer_email text,tpg_assigned_trainer_name text,tpg_assigned_trainer_email text,
      venue_building text DEFAULT 'Room A',venue_block text,venue_street text,venue_floor text,venue_unit text,venue_room text,venue_postal_code text);
    CREATE TABLE course_session(id uuid DEFAULT gen_random_uuid(),course_run_id uuid,deleted boolean DEFAULT false,
      session_number text,start_date text,start_time text,end_time text);
    CREATE TABLE course_run_trainer(course_run_id uuid,trainer_name text,trainer_email text,assigned_at timestamptz);
    CREATE TABLE course_attendance(session_id uuid,is_present boolean,user_id uuid,nric text);
    CREATE TABLE app_user(id uuid,full_name text,email text);
    CREATE TABLE enrollment(id uuid DEFAULT gen_random_uuid(),course_run_id uuid,user_id uuid,nric text,
      enrolment_status text,email text, raw_data jsonb);
    CREATE TABLE da_application(course_run_id text,application_status text,trainee_email text,enrolment_id text);
    CREATE TABLE company_application(course_run_id text,trainee_email text,ca_cancelled_at timestamptz,auto_enrol_status text);
    CREATE TABLE ssg_enrolment_record(course_run_id text,status text,learner_email text);
    CREATE TABLE ssg_enrolments(course_run_id text,enrolment_status text,course_reference text);
    CREATE TABLE enrolment_detail_request(course_run_uuid uuid,email text,nric text,user_id uuid,enrollment_uuid uuid,status text);
    CREATE TABLE signin_help_request(course_run_uuid uuid,email text);
    CREATE TABLE order_intake(course_run_uuid uuid,order_item_id bigint, course_code text, course_title text,
      start_date date,end_date date,buyer_email text,buyer_name text,quantity int,cancelled_at timestamptz,state text,form_kind text);
    CREATE FUNCTION course_code_at(uuid,timestamptz) RETURNS text LANGUAGE sql AS 'SELECT course_code FROM course WHERE id=$1';
    CREATE FUNCTION course_run_has_learners(uuid,text) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    INSERT INTO course(title,course_type,course_code) VALUES ('Training','WSQ','TGS-20990001');
    INSERT INTO course_run(course_id,course_run_id,start_date,end_date) SELECT id,'90001','2099-04-12','2099-04-12' FROM course;
    INSERT INTO course_session(course_run_id,start_date,start_time,end_time) SELECT id,'20990412','09:00','17:00' FROM course_run;`);
  for (const file of ['create_course_run_calendar_event','create_mms_calendar_intake','storefront_class','admin_calendar_status_queue'])
    await db.query(readFileSync('database/migrations/' + file + '.sql','utf8'));
  const stub = (file: string, exports: unknown) => {
    const id = req.resolve(file);
    const old = req.cache[id];
    req.cache[id] = { id, filename:id, loaded:true, exports } as NodeModule;
    t.after(() => { if (old) req.cache[id] = old; else delete req.cache[id]; });
  };
  let unavailable = false;
  const query = async (sql:string, args?:any[]) => {
    if (unavailable && sql.includes('FROM storefront_class')) throw Error('fixture unavailable');
    if (sql.includes('FROM training_provider')) return { rows: [{sync_google_calendar:true,google_calendar_url:'test@example.invalid'}] };
    // Nested binding writes remain inside the outer rollback-only fixture.
    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return {rows:[]};
    return db.query(sql,args).catch(e=>{ console.error(e.message);throw e; });
  };
  stub('../lib/db',{ __esModule:true, default:{ query,connect:async()=>({query,release(){}}) } });
  stub('../lib/dbSchemaGuard',{ ensureColumns:async()=>{},queryWithoutJit:(_:any,sql:string,args:any[])=>query(sql,args) });
  stub('../lib/calendar/calendarIndexes',{ensureCalendarIndexesSoon(){}});
  stub('../lib/enrolment/classMembershipTables',{ensureClassMembershipTables:async()=>{}});
  stub('../lib/calendar/calendarGuard',{calendarWritesAllowed:()=>true});
  stub('../lib/google-auth/googleAuth',{getGoogleCredentials:async()=>({})});
  stub('../lib/trainingPartnerIdentifiers',{getTrainingPartnerIdentifiers:async()=>({companyAddress:'Room A'})});
  let day = '2099-04-12';
  stub('../lib/ssg/syncRunSessions',{fetchSsgSessions:async()=>({ok:true,sessions:[{startDate:day,startTime:'09:00',endTime:'17:00'}]})});
  const real = req('../lib/calendar/ensureClassCalendarEvent');
  stub('../lib/calendar/ensureClassCalendarEvent',{ ...real,syncExistingCalendarCourseInfo:async()=>({status:'ok'}) });
  const {google} = req('googleapis');
  const writes:string[] = [];
  let event:any;
  const response = () => ({data:structuredClone(event)});
  t.mock.method(google,'calendar',()=>({events:{
    instances(){}, list:async()=>({data:{items:event?[structuredClone(event)]:[]}}),
    get:async({eventId}:any)=>{assert.equal(eventId,event.id);return response();},
    insert:async(args:any)=>{
      assert.equal(args.sendUpdates,'none');
      assert.ok(!event,'duplicate insert');
      event={...args.requestBody,status:'confirmed',etag:'v1',attendees:[],hangoutLink:'https://meet.google.com/abc-defg-hij'};
      writes.push('insert'); return response();
    },
    patch:async(args:any,opts:any)=>{
      assert.equal(args.eventId,event.id);
      assert.equal(args.sendUpdates,'none');
      assert.equal(opts.headers['If-Match'],event.etag);
      Object.assign(event,args.requestBody,{etag:event.etag+'x'});
      writes.push('patch'); return response();
    },
  }}));
  const writer = req('../lib/calendar/googleCalendarWriter');
  const drain = async () => {
    for(let i=0;i<3;i++) await writer.drainCalendarStatusQueue();
    assert.deepEqual((await db.query('SELECT class_key,last_result FROM admin_calendar_status_queue')).rows,[]);
  };
  const guests = () => event.attendees.map((a:any)=>a.email).sort();
  await db.query("UPDATE course_run SET venue_building='Room B'");
  await drain();
  assert.deepEqual(writes,[],'empty class remains hidden');
  await db.query(`INSERT INTO order_intake(course_code,course_title,start_date,end_date,buyer_email,quantity,state,form_kind)
    VALUES('TGS-20990001','Training','2099-04-12','2099-04-12','buyer@example.test',3,'received','company')`);
  await drain();
  assert.deepEqual(guests(),['buyer@example.test']);
  assert.equal(event.extendedProperties.private.tmsAdminStatus,'Pending');
  const id = event.id;
  const initial = writes.length;
  await db.query("UPDATE order_intake SET state='form_sent'; UPDATE course_run SET class_status=class_status");
  await drain();
  assert.equal(writes.length,initial,'unchanged display does not touch Google');
  event.attendees.push({email:'visitor@example.test',responseStatus:'accepted'});
  event.description+='\nCUSTOM NOTES';
  await db.query("INSERT INTO company_application VALUES ('90001','one@example.test',NULL,'pending')");
  await drain();
  assert.deepEqual(guests(),['buyer@example.test','one@example.test','visitor@example.test']);
  unavailable = true;
  const beforeFailure = writes.length;
  await db.query("UPDATE company_application SET trainee_email='two@example.test'");
  await writer.drainCalendarStatusQueue();
  assert.equal(writes.length,beforeFailure,'partial data cannot remove any guest');
  assert.equal((await db.query('SELECT attempts FROM admin_calendar_status_queue')).rows[0].attempts,1);
  unavailable = false;
  await db.query('UPDATE admin_calendar_status_queue SET due_at=now()');
  await drain();
  assert.deepEqual(guests(),['buyer@example.test','two@example.test','visitor@example.test']);
  await db.query(`INSERT INTO enrollment(course_run_id,email,enrolment_status,raw_data)
    SELECT id,'two@example.test','Confirmed','{"source":"storefront-order"}' FROM course_run;
    INSERT INTO course_run_trainer SELECT id,'Trainer','trainer@example.test',now() FROM course_run;`);
  await drain();
  assert.equal(event.extendedProperties.private.tmsAdminStatus,'Confirmed');
  assert.ok(guests().includes('trainer@example.test'));
  await db.query("DELETE FROM course_run_trainer; UPDATE course_run SET venue_building='Room C'");
  await drain();
  assert.equal(event.location,'Room C');
  assert.ok(!guests().includes('trainer@example.test'));
  day='2099-04-14';
  await db.query(`UPDATE order_intake SET start_date='2099-04-14',end_date='2099-04-14';
    UPDATE course_run SET start_date='2099-04-14',end_date='2099-04-14';
    UPDATE course_session SET start_date='20990414'`);
  await drain();
  assert.equal(event.id,id);
  assert.match(event.start.dateTime,/^2099-04-14/);
  assert.equal(event.attendees.find((a:any)=>a.email==='visitor@example.test').responseStatus,'accepted');
  assert.match(event.description,/CUSTOM NOTES/);
  await db.query("UPDATE order_intake SET state='cancelled'; UPDATE enrollment SET enrolment_status='Withdrawn'; UPDATE company_application SET ca_cancelled_at=now()");
  await drain();
  assert.equal(event.status,'cancelled');
  await db.query("UPDATE enrollment SET enrolment_status='Confirmed'");
  await drain();
  assert.equal(event.status,'confirmed');
  assert.deepEqual(guests(),['two@example.test','visitor@example.test']);
  assert.equal(event.id,id);
  assert.equal(writes.filter(w=>w==='insert').length,1);
  const count = writes.length;
  await db.query("UPDATE course_run SET end_date='2000-01-01'");
  await drain();
  assert.equal(writes.length,count,'ending a class cannot remove a historical event');
  event = undefined;
  await db.query(`INSERT INTO order_intake(course_code,course_title,start_date,end_date,buyer_email,quantity,state,form_kind)
    VALUES('TGS-20990001','Training','2099-06-12','2099-06-14','new@example.test',1,'received','personal')`);
  await drain();
  assert.equal(event.start.date,'2099-06-12');
  assert.equal(event.end.date,'2099-06-15');
  assert.deepEqual(guests(),['new@example.test']);
  const provisionalId = event.id;
  await db.query("UPDATE order_intake SET state='cancelled' WHERE buyer_email='new@example.test'");
  await drain();
  assert.equal(event.status,'cancelled');
  await db.query("UPDATE order_intake SET state='received' WHERE buyer_email='new@example.test'");
  await drain();
  assert.equal(event.status,'confirmed');
  assert.equal(event.id,provisionalId);
  await db.query("UPDATE order_intake SET state='cancelled' WHERE buyer_email='new@example.test'");
  await drain();
  event = undefined;

  // A new run receives an unlinked company booking and then loses the last seat.
  await db.query(`INSERT INTO course_run(course_id,course_run_id,start_date,end_date) SELECT id,'90002','2099-07-10','2099-07-10' FROM course;
    INSERT INTO course_session(course_run_id,start_date,start_time,end_time) SELECT id,'20990710','09:00','17:00' FROM course_run WHERE course_run_id='90002';
    INSERT INTO order_intake(course_code,course_title,start_date,end_date,buyer_email,quantity,state,form_kind)
      VALUES('TGS-20990001','Training','2099-07-10','2099-07-10','company@example.test',3,'received','company')`);
  day='2099-07-10';
  await drain();
  assert.deepEqual(guests(),['company@example.test']);
  await db.query("UPDATE order_intake SET state='cancelled' WHERE buyer_email='company@example.test'");
  await drain();
  assert.equal(event.status,'cancelled');

});
