import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { Pool } from 'pg';

const run = process.env.MMS_CALENDAR_DB_TEST === '1';
test('real PostgreSQL receipts, cursor, shared Calendar runtime and same-invocation enrichment', { skip: !run }, async()=>{
  // Only a dedicated loopback fixture; never load .env or the application's real db module.
  const db = new Pool({host:'127.0.0.1',port:15448,user:'postgres',password:'isolated-calendar-only',database:'calendar_fixture'});
  assert.equal((await db.query('SELECT current_database() name')).rows[0].name,'calendar_fixture');
  const sql=await readFile('database/migrations/create_mms_calendar_intake.sql','utf8');
  await db.query(sql);await db.query(sql);
  await db.query('TRUNCATE calendar_class_event,mms_calendar_receipt,mms_calendar_cursor,mms_calendar_run,mms_calendar_email_output,mms_calendar_alert');
  await db.query(`CREATE TABLE IF NOT EXISTS course(id uuid PRIMARY KEY,course_code text,new_course_code text,title text);
    CREATE TABLE IF NOT EXISTS course_code_history(course_id uuid,code text);
    CREATE TABLE IF NOT EXISTS ssg_enrolments(course_run_id text,course_reference text);
    CREATE TABLE IF NOT EXISTS course_run(id uuid PRIMARY KEY,course_id uuid,course_run_id text,is_deleted boolean,class_status text,start_date date,end_date date,class_type text,venue_building text,created_at timestamptz DEFAULT now());
    CREATE TABLE IF NOT EXISTS course_session(id uuid PRIMARY KEY,course_run_id uuid,start_date date,start_time time,end_time time,deleted boolean);
    CREATE TABLE IF NOT EXISTS course_run_calendar_event(course_run_id uuid,event_date date,google_event_id text UNIQUE,base_event_id text,PRIMARY KEY(course_run_id,event_date));
    CREATE OR REPLACE FUNCTION course_code_at(uuid,timestamptz) RETURNS text LANGUAGE sql STABLE AS 'SELECT course_code FROM course WHERE id=$1';
    TRUNCATE course,course_run,course_session,course_run_calendar_event,course_code_history,ssg_enrolments;
    INSERT INTO course VALUES('11111111-1111-4111-8111-111111111111','TGS-2023036653',NULL,'Synthetic Funded Course');
    INSERT INTO course_run VALUES('22222222-2222-4222-8222-222222222222','11111111-1111-4111-8111-111111111111','1513627',false,'Confirmed','2026-12-09','2026-12-09','Physical','Fixture Room',now());
    INSERT INTO course_session VALUES('33333333-3333-4333-8333-333333333333','22222222-2222-4222-8222-222222222222','2026-12-09','10:00','16:30',false);`);
  const events=new Map<string,any>();const effects:string[]=[];let sourceStatus='Received',modifiedAt='2026-12-02 01:00:00';let malformed=false;
  const alerts:any[]=[];let ssgEnd='16:30',bookingEmail='fixture@example.test',quantity='1',enrichmentFails=false,upcomingScopeProbe=false,upcomingFeedUnavailable=false;
  const requests: { scan: string; classStartFrom?: string; after: { itemId: number } }[] = [];
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });
  let confirmationRows: ReturnType<typeof receipt>[] | undefined;
  const receipt=()=>({orderId:1,orderItemId:2,productId:3,registrationNumber:'FIXTURE-10001',modifiedAt,courseCode:'C1097',courseTitle:'Power Query',
    sourceStatus,startDate:'2026-12-09',endDate:'2026-12-09',externalRunId:null,person:{email:bookingEmail,name:'Synthetic Learner'},
    sessions:[{startAt:'2026-12-09T10:00:00+08:00',endAt:'2026-12-09T16:30:00+08:00',deliveryMode:'Physical',venue:'Fixture Room'}],facts:{quantity,courseDateLabel:'9 Dec 2026'},issues:[]});
  const server=createServer(async(req,res)=>{
    assert.equal(req.headers['x-api-key'],'fixture-key');let body='';for await(const chunk of req)body+=chunk;
    const input = JSON.parse(body);
    requests.push(input);
    if (upcomingFeedUnavailable && input.scan === 'upcoming') {
      res.writeHead(503).end(); return;
    }
    const rows = receipt().modifiedAt > input.after.modifiedAt ? [receipt()] : [];
    const probeRows=[
      {...receipt(),orderItemId:400,modifiedAt:'2015-01-01 00:00:00',startDate:'2015-01-24',endDate:'2015-01-24',sessions:[],facts:{quantity:'1'},person:{email:'expired@example.test',name:'Historical'}},
      {...receipt(),orderItemId:401,modifiedAt:'2015-01-01 00:00:00',startDate:'2099-01-24',endDate:'2099-01-24',sessions:[],facts:{quantity:'1'},person:{email:'future@example.test',name:'Future'}},
      {...receipt(),orderItemId:402,modifiedAt:'2015-01-01 00:00:00',startDate:null,endDate:null,sessions:[],facts:{quantity:'1'}},
      {...receipt(),orderItemId:403,startDate:'2015-01-01',endDate:'2099-02-03',sessions:[],facts:{quantity:'1'},person:{email:'already-started@example.test',name:'Already Started'}},
      {...receipt(),orderItemId:404,startDate:'2015-01-01',sessions:[],facts:{quantity:'1',currentAssignment:{schedule:{startDate:'2099-02-01',endDate:'2099-02-01',startTime:'10:00',endTime:'12:00'}}}}
    ];
    const receipts = input.scan === 'upcoming' ? (confirmationRows || (upcomingScopeProbe ? probeRows : [])).filter(r => r.orderItemId > input.after.itemId) : rows;
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({schemaVersion:1,mode:'feed',target:{...input.target,...(malformed?{storeId:99}:{})},scan:input.scan,
      through:input.through || '2026-12-02 03:00:00',throughItemId:confirmationRows ? 406 : upcomingScopeProbe ? 404 : 2,complete:true,hasMore:input.scan==='upcoming'&&upcomingScopeProbe&&receipts.length>0,
      classStartFrom:input.classStartFrom,
      next:receipts.length?{modifiedAt:receipts[receipts.length-1].modifiedAt,itemId:receipts[receipts.length-1].orderItemId}:input.after,receipts}));
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=(server.address() as {port:number}).port;
  const config={baseUrl:`http://127.0.0.1:${port}`,apiKey:'fixture-key',target:{providerId:'fixture',siteKey:'sg',storeId:1,countryCode:'SG'},
    since:'2026-12-01 00:00:00',calendarId:'fixture-calendar',physicalVenue:'Fixture Room',legacyWritersRetired:true,notify:true};
  const client={calendarId:'fixture-calendar',calendar:{events:{
    list:async()=>({data:{items:[...events.values()].map(e=>structuredClone(e))}}),
    get:async(p:any)=>{if(!events.has(p.eventId))throw Object.assign(new Error('not found'),{code:404});return{data:structuredClone(events.get(p.eventId))};},
    createEvent:async(p:any)=>{effects.push('create');const event={...structuredClone(p.requestBody),etag:'v1',status:'confirmed'};events.set(event.id,event);return{data:structuredClone(event)};},
    applyPatch:async(p:any,o:any)=>{effects.push('patch');const e=events.get(p.eventId);assert.equal(o.headers['If-Match'],e.etag);Object.assign(e,structuredClone(p.requestBody),{etag:'v'+effects.length});return{data:structuredClone(e)};},
  }}};
  const requireFixture=createRequire(path.join(process.cwd(),'tests/mms-registration-calendar-runtime.test.ts'));
  const originals=new Map<string,any>();
  const replace=(name:string,exports:any)=>{const id=requireFixture.resolve(name);originals.set(id,requireFixture.cache[id]);requireFixture.cache[id]={id,filename:id,loaded:true,exports} as any;};
  replace('../lib/db',{__esModule:true,default:db});
  replace('../lib/ssg/syncRunSessions',{fetchSsgSessions:async()=>({ok:true,sessions:[{startDate:'20261209',endDate:'20261209',startTime:'10:00',endTime:ssgEnd}]})});
  replace('../lib/calendar/calendarClient',{getCalendarClient:async()=>client,getCalendarReadClient:async()=>client});
  replace('../lib/calendar/mmsCalendarConfig',{mmsCalendarConfig:async()=>config});
  replace('../lib/calendar/mmsCalendarEmailOutput',{deliverMmsCalendarEmailOutput:async()=>({status:'not_configured',delivered:0})});
  replace('../lib/services/emailService',{emailService:{sendEmail:async(options:any)=>{alerts.push(options);return{success:true};}}});
  // Keep the real basic entry point, but observe the existing enrichment boundary.
  requireFixture('../lib/calendar/ensureClassCalendarEvent');
  const ensure=requireFixture('../lib/calendar/ensureClassCalendarEvent');
  const oldRefresh=ensure.syncExistingCalendarCourseInfo;
  // CommonJS transpilation exposes live property bindings for this existing function.
  const ensurePath=requireFixture.resolve('../lib/calendar/ensureClassCalendarEvent');
  const wrapped={...ensure,syncExistingCalendarCourseInfo:async()=>{effects.push('enrich');if(enrichmentFails)throw new Error('synthetic enrichment unavailable');return{status:'ok',updated:0};}};
  replace('../lib/calendar/ensureClassCalendarEvent',wrapped);
  try {
    const service=requireFixture('../lib/calendar/mmsCalendarService');
    const first=await service.runMmsRegistrationCalendar({dryRun:false});
    assert.equal(first.status,'ok');assert.equal(first.created,1);assert.equal(first.attendeesAdded,1);assert.deepEqual(effects,['create','patch','enrich']);
    assert.equal((await db.query("SELECT state FROM mms_calendar_receipt")).rows[0].state,'applied');
    assert.equal((await db.query('SELECT count(*)::int n FROM mms_calendar_email_output')).rows[0].n,1);
    const before=(await db.query('SELECT scan FROM mms_calendar_cursor WHERE scope NOT LIKE $1',[ '%:upcoming'])).rows[0].scan;
    effects.length=0;const repeated=await service.runMmsRegistrationCalendar({dryRun:false});assert.equal(repeated.created,0);assert.deepEqual(effects,['enrich']);assert.equal(events.size,1);
    const beforeBad=(await db.query('SELECT scan FROM mms_calendar_cursor WHERE scope NOT LIKE $1',['%:upcoming'])).rows[0].scan;
    malformed=true;const bad=await service.runMmsRegistrationCalendar({dryRun:false});assert.equal(bad.status,'error');
    assert.deepEqual((await db.query('SELECT scan FROM mms_calendar_cursor WHERE scope NOT LIKE $1',['%:upcoming'])).rows[0].scan,beforeBad);malformed=false;
    // A changed receipt is staged first, then processed. Explicit cancellation only removes the owned learner.
    sourceStatus='Cancelled';modifiedAt='2026-12-02 03:01:00';
    // Rewind only this synthetic source cursor to present the new source version within its fixed bound.
    await db.query("UPDATE mms_calendar_cursor SET scan=jsonb_build_object('scan','changes','after',jsonb_build_object('modifiedAt','2026-12-02 00:00:00','itemId',0)) WHERE scope NOT LIKE '%:upcoming'");
    // The fixture cutoff must include the changed record.
    modifiedAt='2026-12-02 02:00:00';
    const cancelled=await service.runMmsRegistrationCalendar({dryRun:false});assert.equal(cancelled.status,'ok');
    assert.equal([...events.values()][0].attendees.length,0);assert.equal((await db.query('SELECT state FROM mms_calendar_receipt')).rows[0].state,'cancelled');
    // Warnings and even total enrichment failure cannot undo a group booking invitation.
    sourceStatus='Received';quantity='3';bookingEmail='group@example.test';enrichmentFails=true;
    await db.query("UPDATE mms_calendar_cursor SET scan=jsonb_build_object('scan','changes','after',jsonb_build_object('modifiedAt','2026-12-02 00:00:00','itemId',0)) WHERE scope NOT LIKE '%:upcoming'");
    const group=await service.runMmsRegistrationCalendar({dryRun:false});assert.equal(group.status,'review');assert.equal(group.errors,0);assert.equal(group.attendeesAdded,1);
    assert.equal((await db.query('SELECT state FROM mms_calendar_receipt')).rows[0].state,'applied');assert.ok([...events.values()][0].attendees.some((a:any)=>a.email==='group@example.test'));
    const groupEffects=effects.filter(value=>value!=='enrich').length;await service.runMmsRegistrationCalendar({dryRun:false});assert.equal(effects.filter(value=>value!=='enrich').length,groupEffects);
    enrichmentFails=false;quantity='1';bookingEmail='fixture@example.test';
    // A large old review backlog cannot take the slot of a newly received application.
    const scope=(await db.query('SELECT scope FROM mms_calendar_receipt LIMIT 1')).rows[0].scope;
    const old={...receipt(),person:{email:null,name:'Incomplete old record'},startDate:'2026-01-01',endDate:'2026-01-01'};
    await db.query(`INSERT INTO mms_calendar_receipt(scope,item_id,order_id,source_modified_at,source_hash,receipt,state)
      SELECT $1,n,1,'2026-01-01 00:00:00','old-'||n,$2::jsonb || jsonb_build_object('orderItemId',n),'review' FROM generate_series(100,220) n`,[scope,JSON.stringify(old)]);
    const fresh={...receipt(),orderItemId:300,person:{email:'newest@example.test',name:'Newest'}};
    await db.query("INSERT INTO mms_calendar_receipt(scope,item_id,order_id,source_modified_at,source_hash,receipt,state) VALUES($1,300,1,'2026-12-03 00:00:00','newest',$2::jsonb,'pending')",[scope,JSON.stringify(fresh)]);
    await service.runMmsRegistrationCalendar({dryRun:false});assert.equal((await db.query('SELECT state FROM mms_calendar_receipt WHERE item_id=300')).rows[0].state,'applied');
    await db.query('DELETE FROM mms_calendar_receipt WHERE item_id>=100');
    // Both ownership gates and read-only previews are enforced before business mutation.
    config.legacyWritersRetired=false;effects.length=0;const gated=await service.runMmsRegistrationCalendar({dryRun:false});assert.equal(gated.reason,'legacy_writer_cutover_required');assert.equal(effects.length,0);
    const funded={...receipt(),sourceStatus:'Received',courseCode:'TGS-2023036653',courseTitle:'Synthetic Funded Course',externalRunId:'1513627'};
    const resolved=await service.resolveMmsCalendarClass(funded,'fixture','Fixture Room');
    assert.match(resolved.key,/^class:/);assert.equal(resolved.courseRunId,'1513627');
    const ensured=await ensure.ensureClassCalendarEvent(resolved);assert.equal(ensured.created,1);
    const again=await ensure.ensureClassCalendarEvent(resolved);assert.equal(again.created,0);assert.equal(again.kept,1);
    // Production may retain bindings created under the previous lms:UUID key.
    const legacyKey='lms:22222222-2222-4222-8222-222222222222';
    const basic=requireFixture('../lib/calendar/basicClassCalendar');
    const fundedEvent=(await db.query("SELECT google_event_id FROM course_run_calendar_event WHERE course_run_id='22222222-2222-4222-8222-222222222222'")).rows[0].google_event_id;
    await db.query('UPDATE calendar_class_event SET class_key=$2 WHERE class_key=$1',[resolved.key,legacyKey]);
    events.get(fundedEvent).extendedProperties.private.lmsClassOwner=basic.basicHash(['fixture-calendar',legacyKey]);
    const migrated=await ensure.ensureClassCalendarEvent('22222222-2222-4222-8222-222222222222');assert.equal(migrated.errors,0);assert.equal(migrated.kept,1);assert.equal(migrated.created,0);
    await db.query("UPDATE course_session SET end_time='17:00' WHERE course_run_id='22222222-2222-4222-8222-222222222222'");
    const localDifference=await service.resolveMmsCalendarClass(funded,'fixture','Fixture Room');assert.equal(localDifference.sessions[0].endTime,'16:30');
    ssgEnd='17:00';
    const priorEffects=effects.length;const stale=await ensure.ensureClassCalendarEvent({...resolved,registrationFirst:false});assert.equal(stale.reason,'class_source_changed');assert.equal(effects.length,priorEffects);
    const current=await ensure.ensureClassCalendarEvent('22222222-2222-4222-8222-222222222222');assert.equal(current.updated,1);
    await db.query("UPDATE course_session SET end_time='16:30' WHERE course_run_id='22222222-2222-4222-8222-222222222222'");
    ssgEnd='16:30';
    await ensure.ensureClassCalendarEvent('22222222-2222-4222-8222-222222222222');
    assert.equal((await db.query('SELECT count(*)::int n FROM course_run_calendar_event')).rows[0].n,1);
    assert.ok((await service.resolveMmsCalendarClass({...funded,externalRunId:'999999'},'fixture','Fixture Room')).warnings.includes('booking_run_label_for_human_review'));
    const concurrent={key:'fixture:concurrent',courseCode:'C1750',title:'Concurrent Synthetic Course',mmsClassId:'C003333',
      sessions:[{key:'2026-12-10',date:'2026-12-10',startTime:'10:00',endTime:'16:30',mode:'Physical',venue:'Fixture Room'}],attendees:[]};
    const pair=await Promise.all([ensure.ensureClassCalendarEvent(concurrent),ensure.ensureClassCalendarEvent(concurrent)]);
    assert.equal(pair.reduce((sum:number,result:any)=>sum+result.created,0),1);
    await db.query(`INSERT INTO course VALUES('44444444-4444-4444-8444-444444444444','C1097',NULL,'Synthetic Non-funded Course');
      INSERT INTO course_run VALUES('55555555-5555-4555-8555-555555555555','44444444-4444-4444-8444-444444444444','C004124',false,'Confirmed','2026-12-09','2026-12-09','Physical','Fixture Room',now());
      INSERT INTO course_session VALUES('66666666-6666-4666-8666-666666666666','55555555-5555-4555-8555-555555555555','2026-12-09','10:00','16:30',false);
      CREATE TABLE IF NOT EXISTS mms_sync_source(tms_run_uuid uuid,course_code text,target_result jsonb);TRUNCATE mms_sync_source;`);
    const runtime=requireFixture('../lib/calendar/basicCalendarRuntime');
    await assert.rejects(runtime.loadBasicLmsClass('55555555-5555-4555-8555-555555555555'),/mms_class_mapping_required/);
    await db.query(`INSERT INTO mms_sync_source VALUES('55555555-5555-4555-8555-555555555555','C1097','{"class_id":"C004124"}')`);
    const linked=await service.resolveMmsCalendarClass({...receipt(),nativeClass:{runId:11,classId:'C004124',eventId:'existing-fixture-event'}},'fixture','Fixture Room');
    assert.equal(linked.lmsRunId,'55555555-5555-4555-8555-555555555555');assert.equal(linked.courseRunId,undefined);assert.equal(linked.mmsClassId,'C004124');
    // Even if the source index is stale, the effective start date is checked before queuing.
    config.legacyWritersRetired = true;
    upcomingScopeProbe = true;
    await db.query("DELETE FROM mms_calendar_cursor WHERE scope LIKE '%:upcoming'");
    await db.query("INSERT INTO mms_calendar_cursor(scope,scan) VALUES($1,$2::jsonb)", [scope + ':snapshot', JSON.stringify({after:{itemId:999}})]);
    const upcoming = await service.runMmsRegistrationCalendar({dryRun:false});
    assert.equal(upcoming.errors, 0);
    assert.deepEqual(upcoming.catchUp, {status:'in_progress',read:5});
    assert.equal(requests.at(-1)?.classStartFrom, today);
    assert.equal(requests.at(-1)?.after.itemId, 0);
    assert.deepEqual((await db.query('SELECT item_id::int,state FROM mms_calendar_receipt WHERE item_id BETWEEN 400 AND 404 ORDER BY item_id')).rows,
      [{item_id:401,state:'applied'},{item_id:404,state:'applied'}]);
    assert.equal((await db.query("SELECT scan FROM mms_calendar_cursor WHERE scope LIKE '%:upcoming'")).rows[0].scan.after.itemId,404);
    assert.ok(![...events.values()].some(e=>e.attendees?.some((a:any)=>['expired@example.test','already-started@example.test'].includes(a.email))));
    const writesBeforeRetry = effects.filter(x=>x!=='enrich').length;
    await db.query("UPDATE mms_calendar_cursor SET scan=scan || jsonb_build_object('classStartFrom','2015-01-01') WHERE scope LIKE '%:upcoming'");
    await service.runMmsRegistrationCalendar({dryRun:false});
    assert.equal(requests.at(-1)?.after.itemId, 404);
    assert.equal(requests.at(-1)?.classStartFrom, today);
    assert.equal(effects.filter(x=>x!=='enrich').length, writesBeforeRetry);
    upcomingScopeProbe = false;
    await db.query('DELETE FROM mms_calendar_receipt WHERE item_id IN (401,404)');
    await db.query("DELETE FROM mms_calendar_cursor WHERE scope LIKE '%:upcoming' OR scope LIKE '%:snapshot'");
    // MMS can be indexing during rollout. The regular feed and existing queue still run.
    upcomingFeedUnavailable = true;
    const queuedWhileIndexing = {...receipt(), orderItemId:405, startDate:'2099-03-01', endDate:'2099-03-01', sessions:[]};
    await db.query("INSERT INTO mms_calendar_receipt(scope,item_id,order_id,source_modified_at,source_hash,receipt,state) VALUES($1,405,1,$2,'rollout',$3::jsonb,'pending')", [scope,queuedWhileIndexing.modifiedAt,JSON.stringify(queuedWhileIndexing)]);
    const indexing = await service.runMmsRegistrationCalendar({dryRun:false});
    assert.equal(indexing.errors, 0);
    assert.equal(indexing.catchUp.reason, 'upcoming_mms_feed_unavailable');
    assert.equal((await db.query('SELECT state FROM mms_calendar_receipt WHERE item_id=405')).rows[0].state, 'applied');
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM mms_calendar_cursor WHERE scope LIKE '%:upcoming'")).rows[0].n, 0);
    upcomingFeedUnavailable = false;
    await db.query('DELETE FROM mms_calendar_receipt WHERE item_id=405');
    const cancelledBooking = {...receipt(), orderItemId:406, startDate:'2099-04-01', endDate:'2099-04-01', sessions:[],
      person:{email:'cancelled-calendar-fixture@example.test',name:'Synthetic Learner'}};
    const putCancellationReceipt = (hash:string)=>db.query(`INSERT INTO mms_calendar_receipt
      (scope,item_id,order_id,source_modified_at,source_hash,receipt,state) VALUES($1,406,1,$2,$3,$4::jsonb,'pending')
      ON CONFLICT(scope,item_id) DO UPDATE SET source_hash=EXCLUDED.source_hash,state='pending'`,
      [scope,cancelledBooking.modifiedAt,hash,JSON.stringify(cancelledBooking)]);
    await putCancellationReceipt('before-manual-cancellation');
    await service.runMmsRegistrationCalendar({dryRun:false});
    const beforeCancellation=(await db.query('SELECT result FROM mms_calendar_receipt WHERE item_id=406')).rows[0].result;
    const [cancelledId]=beforeCancellation.eventIds;
    assert.ok(events.has(cancelledId));
    const mixed=await service.markManualMmsCalendarCancellation([cancelledId,'f'.repeat(64)]);
    assert.equal(mixed.success,false);
    const binding=()=>db.query('SELECT manual_cancelled_at FROM calendar_class_event WHERE event_id=$1',[cancelledId]);
    assert.equal((await binding()).rows[0].manual_cancelled_at,null);
    const marked=await service.markManualMmsCalendarCancellation([cancelledId]);
    assert.equal(marked.success,true);
    assert.deepEqual(marked.registrations, [{registration_number:cancelledBooking.registrationNumber,state:'cancelled',sessions:['2099-04-01']}]);
    assert.ok((await binding()).rows[0].manual_cancelled_at);
    events.delete(cancelledId);
    const writesBeforeCancellationReplay=effects.filter(value=>value!=='enrich').length;
    const originalClass=beforeCancellation.class;
    const withAddedSession={...originalClass,sessions:[...originalClass.sessions,
      {...originalClass.sessions[0],key:'2099-04-02',date:'2099-04-02'}]};
    const addedSession=await runtime.writeBasicCalendar(withAddedSession,client);
    assert.deepEqual(addedSession.suppressedSessionKeys,['2099-04-01','2099-04-02']);
    assert.equal(addedSession.created,0);
    await putCancellationReceipt('changed-after-manual-cancellation');
    const replay=await service.runMmsRegistrationCalendar({dryRun:false});
    assert.equal(replay.suppressed,1);
    assert.equal(replay.errors,0);
    assert.equal(effects.filter(value=>value!=='enrich').length,writesBeforeCancellationReplay);
    assert.equal((await db.query('SELECT state FROM mms_calendar_receipt WHERE item_id=406')).rows[0].state,'cancelled');
    assert.equal(events.has(cancelledId),false);
    const historic = { ...receipt(), orderItemId: 400, modifiedAt: '2026-12-02 01:00:00', startDate: '2099-07-01', endDate: '2099-07-01',
      facts: { quantity: '1', courseDateLabel: '1 Jul 2099' }, sessions: [{ ...receipt().sessions[0], startAt: '2099-07-01T10:00:00+08:00', endAt: '2099-07-01T16:30:00+08:00' }] };
    const historicClass = await service.resolveMmsCalendarClass(historic, scope, config.physicalVenue);
    const [historicEvent] = (await runtime.writeBasicCalendar(historicClass, client)).eventIds;
    confirmationRows = [historic, { ...historic, orderItemId: 401, person: { email: 'missing-guest@example.test', name: 'Missing Guest' } },
      { ...historic, orderItemId: 402, courseTitle: 'Different Course' },
      { ...historic, orderItemId: 403, modifiedAt: '2026-12-02 02:15:00' },
      { ...cancelledBooking, modifiedAt: '2026-12-02 01:00:00' }];
    const confirmation = { placedBefore: '2026-12-02 02:00:00', after: { modifiedAt: '1970-01-01 00:00:00', itemId: 0 } };
    const effectsBeforeConfirmation = [...effects];
    const outputCount = async () => (await db.query('SELECT count(*)::int n FROM mms_calendar_email_output')).rows[0].n;
    const outputsBeforeConfirmation = await outputCount();
    const preview = await service.confirmExistingMmsCalendarApplications(confirmation);
    assert.deepEqual(preview.results.map((row:any) => row.outcome), ['verified','guest_missing','class_event_missing','placement_before_cutover_unverified','cancelled']);
    assert.equal((await db.query('SELECT 1 FROM mms_calendar_receipt WHERE item_id=400')).rowCount, 0);
    const selection = { ...confirmation, through: preview.through, throughItemId: preview.throughItemId, applyItemIds: [400,401,402,403,406] };
    const confirmed = await service.confirmExistingMmsCalendarApplications(selection);
    assert.deepEqual(confirmed.results.map((row:any) => row.outcome), ['marked_applied','guest_missing','class_event_missing','placement_before_cutover_unverified','cancelled']);
    const readback = (await db.query('SELECT state,result FROM mms_calendar_receipt WHERE item_id=400')).rows[0];
    assert.equal(readback.state, 'applied');
    assert.deepEqual(readback.result.eventIds, [historicEvent]);
    assert.deepEqual(readback.result.managedEmails, []);
    assert.equal((await service.confirmExistingMmsCalendarApplications(selection)).results[0].outcome, 'already_applied');
    assert.deepEqual(effects, effectsBeforeConfirmation);
    assert.equal(await outputCount(), outputsBeforeConfirmation);
    confirmationRows = undefined;
    // Real PHP controller + real MySQL sales rows -> HTTP client -> real PostgreSQL -> shared writer.
    if(process.env.MMS_CALENDAR_HTTP_TEST==='1') {
      config.legacyWritersRetired=true;config.baseUrl='http://127.0.0.1:18097';config.since='2026-11-30 00:00:00';
      (config as any).alertRecipients=['fixture-ops@example.test'];
      events.set('existing-fixture-event',{id:'existing-fixture-event',etag:'existing-v1',status:'confirmed',description:'C1097',summary:'Power Query',
        start:{dateTime:'2026-12-09T10:00:00+08:00'},end:{dateTime:'2026-12-09T16:30:00+08:00'},attendees:[]});
      const count=events.size,alertCount=alerts.length;const actual=await service.runMmsRegistrationCalendar({dryRun:false});
      assert.equal(actual.status,'review',JSON.stringify(actual));assert.equal(actual.created,2);assert.equal(actual.errors,0);assert.equal(actual.attendeesAdded,4);assert.equal(events.size,count+2);
      assert.equal(actual.reviewDetails.filter((r:any)=>r.reason==='unsupported_course_code').length,0);
      assert.equal((await db.query("SELECT count(*)::int n FROM mms_calendar_receipt WHERE state='applied' AND receipt->>'registrationNumber'='SG-FIXTURE-1'")).rows[0].n,4);
      assert.ok([...events.values()].some(e=>e.description?.includes('C1097') && e.attendees?.some((a:any)=>a.email==='synthetic@example.test')));
      assert.equal(alerts.length,alertCount+1);assert.equal(alerts[0].avoidDuplicateRetry,true);
      await service.runMmsRegistrationCalendar({dryRun:false});assert.equal(alerts.length,alertCount+1);
      const tableState=async()=>JSON.stringify((await db.query("SELECT (SELECT jsonb_agg(to_jsonb(t) ORDER BY scope,item_id) FROM mms_calendar_receipt t) receipts,(SELECT jsonb_agg(to_jsonb(c) ORDER BY scope) FROM mms_calendar_cursor c) cursors,(SELECT count(*) FROM mms_calendar_run) runs,(SELECT count(*) FROM mms_calendar_email_output) outputs")).rows[0]);
      const untouched=await tableState();const writes=effects.filter(value=>value!=='enrich').length;
      await service.runMmsRegistrationCalendar({dryRun:true});assert.equal(await tableState(),untouched);assert.equal(effects.filter(value=>value!=='enrich').length,writes);
      replace('../lib/auth/requireRole',{getAuthedUser:async(req:any)=>req.headers.authorization==='fixture-admin'?{roles:new Set(['admin']),isService:false}:req.headers.authorization==='fixture-learner'?{roles:new Set(['learner']),isService:false}:null});
      replace('../lib/cors',{cors:()=>false});
      const authId=requireFixture.resolve('../lib/auth/withAuth');originals.set(authId,requireFixture.cache[authId]);delete requireFixture.cache[authId];
      const route=requireFixture('../pages/api/external/mms-registration-calendar').default;
      const response=()=>({statusCode:200,body:null as any,setHeader(){},status(code:number){this.statusCode=code;return this;},json(body:any){this.body=body;return this;}});
      const anonymous=response();await route({method:'GET',headers:{}},anonymous);assert.equal(anonymous.statusCode,401);
      const learner=response();await route({method:'GET',headers:{authorization:'fixture-learner'}},learner);assert.equal(learner.statusCode,403);
      const admin=response();await route({method:'GET',headers:{authorization:'fixture-admin'}},admin);assert.equal(admin.statusCode,200);assert.equal(admin.body.configured,true);assert.ok(admin.body.reviews.some((r:any)=>r.state==='applied' && r.warnings?.length));
      const invalid=response();await route({method:'POST',headers:{authorization:'fixture-admin'},body:{dryRun:'false'}},invalid);assert.equal(invalid.statusCode,400);
    }
  } finally {
    void oldRefresh;void ensurePath;
    for(const [id,entry]of originals)if(entry)requireFixture.cache[id]=entry;else delete requireFixture.cache[id];
    await new Promise<void>(resolve=>server.close(()=>resolve()));await db.end();
  }
});
