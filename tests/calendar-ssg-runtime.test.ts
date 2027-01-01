import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';

test('funded identity ignores storefront hours/end date and local TMS hours; Calendar uses live SSG',async()=>{
  const fixtureRequire=createRequire(path.join(process.cwd(),'tests/calendar-ssg-runtime.test.ts'));
  const originals=new Map<string,any>();
  const replace=(name:string,exports:any)=>{const id=fixtureRequire.resolve(name);originals.set(id,fixtureRequire.cache[id]);fixtureRequire.cache[id]={id,filename:id,loaded:true,exports} as any;};
  const run={id:'fixture-run',course_run_id:'1464483',course_code:'TGS-2025052468',title:'Example Course',
    meta:{start_date:'2026-12-07',class_type:'Physical',venue_building:'Fixture Room'}};
  const queries:string[]=[];let ambiguous=false,available=true,endTime='18:00',startDate='20261207';
  const pool={query:async(sql:string,values:any[])=>{
    queries.push(sql);
    if(sql.includes('SELECT cr.id,c.title'))return {rows:Array.from({length:ambiguous?2:1},()=>({id:run.id,title:run.title,course_run_id:run.course_run_id}))};
    if(sql.includes('to_jsonb(cr) meta'))return {rows:[run]};
    if(sql.includes('SELECT c.id'))return {rows:[{id:'fixture-course'}]};
    if(sql.includes('course_session'))throw new Error('Funded Calendar must not read local session timing');
    if(sql.includes("to_regclass('public.course_code_history')"))return{rows:[{kept:false}]};
    throw new Error('Unexpected fixture query');
  }};
  const reads:{runId:string;code:string}[]=[];
  replace('../lib/db',{__esModule:true,default:pool});
  replace('../lib/ssg/syncRunSessions',{fetchSsgSessions:async(runId:string,code:string)=>{
    reads.push({runId,code});return {ok:available,sessions:[{startDate,endDate:startDate,startTime:'09:15',endTime}]};
  }});
  replace('../lib/services/emailService',{emailService:{sendEmail:async()=>{throw new Error('No production mail');}}});
  try{
    const runtime=fixtureRequire('../lib/calendar/basicCalendarRuntime');
    const service=fixtureRequire('../lib/calendar/mmsCalendarService');
    const receipt={orderId:1,orderItemId:2,productId:3,registrationNumber:'SYNTHETIC',modifiedAt:'2026-12-03 00:00:00',
      courseCode:run.course_code,courseTitle:run.title,sourceStatus:'Received',startDate:'2026-12-07',endDate:'2026-12-09',externalRunId:null,
      person:{email:'learner@example.test',name:'Synthetic'},sessions:[],
      facts:{quantity:'1',courseDateLabel:'7-9 Dec 2026',courseStartTime:'09:30',courseEndTime:'18:30',deliveryLabels:{'Mode of Training':'Physical Classroom Training'}},issues:[]};
    const resolved=await service.resolveMmsCalendarClass(receipt,'fixture','Room');
    assert.equal(resolved.courseRunId,'1464483');assert.equal(resolved.usesSsgSchedule,true);
    assert.deepEqual(resolved.sessions.map((s:any)=>[s.date,s.startTime,s.endTime]),[['2026-12-07','09:15','18:00']]);
    assert.deepEqual(reads,[{runId:'1464483',code:'TGS-2025052468'}]);
    assert.ok(!queries.some(sql=>/INSERT|UPDATE|DELETE|ALTER/.test(sql))); // Preview source resolution is read-only.
    assert.ok(!queries.find(sql=>sql.includes('SELECT cr.id,c.title'))!.includes('end_date'));
    const unmatched=await service.resolveMmsCalendarClass({...receipt,courseTitle:'Different Course'},'fixture','Room');assert.equal(unmatched.courseRunId,undefined);assert.equal(unmatched.sessions[0].startTime,'09:30');
    const label=await service.resolveMmsCalendarClass({...receipt,externalRunId:'999999'},'fixture','Room');assert.equal(label.courseRunId,run.course_run_id);assert.ok(label.warnings.includes('booking_run_label_for_human_review'));
    ambiguous=true;const duplicate=await service.resolveMmsCalendarClass(receipt,'fixture','Room');assert.ok(duplicate.warnings.includes('multiple_lms_class_matches'));ambiguous=false;
    available=false;const fallback=await service.resolveMmsCalendarClass(receipt,'fixture','Room');assert.equal(fallback.courseRunId,undefined);assert.equal(fallback.sessions[0].startTime,'09:30');assert.equal(fallback.key,resolved.key);available=true;
    startDate='20261208';await assert.rejects(runtime.loadBasicLmsClass(run.id),/ssg_run_start_date_conflict/);startDate='20261207';
    endTime='17:00';const changed=await runtime.loadBasicLmsClass(run.id);assert.notEqual(changed.sourceFingerprint,resolved.sourceFingerprint);
    const virtual=await service.resolveMmsCalendarClass({...receipt,sessions:[],facts:{...receipt.facts,deliveryLabels:{'Mode of Training':'Virtual'}}},'fixture','Room');
    assert.equal(virtual.courseRunId,run.course_run_id);assert.ok(virtual.warnings.includes('delivery_mode_for_human_review'));assert.deepEqual(virtual.attendees,['learner@example.test']);
    const context={classes:new Map()};reads.length=0;
    await service.resolveMmsCalendarClass(receipt,'fixture','Room',context);
    const second=await service.resolveMmsCalendarClass({...receipt,person:{email:'second@example.test',name:'Second'}},'fixture','Room',context);
    assert.equal(reads.length,1);assert.deepEqual(second.attendees,['second@example.test']);
    available=false;reads.length=0;const outage={classes:new Map()};
    await service.resolveMmsCalendarClass(receipt,'fixture','Room',outage);
    const next=await service.resolveMmsCalendarClass(receipt,'fixture','Room',outage);assert.equal(reads.length,1);assert.equal(next.courseRunId,undefined);
  }finally{for(const [id,entry]of originals)if(entry)fixtureRequire.cache[id]=entry;else delete fixtureRequire.cache[id];}
});
