import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureBasicClassCalendar, type BasicCalendarClass, type BasicBinding, type BasicCalendarDependencies } from '../lib/calendar/basicClassCalendar';
import { validateMmsFeedPage, readMmsFeed, type FeedRequest, type MmsCalendarReceipt } from '../lib/calendar/mmsRegistrationFeed';
import { mmsBookingClass } from '../lib/calendar/mmsCalendarResolution';

const base: BasicCalendarClass = { key: 'mms:fixture', courseCode: 'C1097', title: 'Power Query', mmsClassId: 'C004124',
  sessions: [{ key: '2026-12-09', date: '2026-12-09', startTime: '10:00', endTime: '16:30', mode: 'Physical', venue: 'Fixture Room' }], attendees: ['learner@example.test'] };
function fixture() {
  const remote = new Map<string, any>(); const bindings = new Map<string, BasicBinding>();
  const writes: { op: string; request: any }[] = []; let failList = false, lostInsert = false, lostPatch = false, conflict = false;
  let pageTwo: any[] | null = null;
  const deps: BasicCalendarDependencies = { calendarId: 'fixture-calendar', binding: async s=>bindings.get(s.key) || null,
    save: async (s,b)=>{ bindings.set(s.key, structuredClone(b)); }, events: {
      list: async (p: any) => { if (failList) throw new Error('fixture list failed'); return { data: p.pageToken ? { items: pageTwo || [] } : { items: [...remote.values()].map(e=>structuredClone(e)), ...(pageTwo ? { nextPageToken: 'second' } : {}) } }; },
      get: async (p: any) => { if (!remote.has(p.eventId)) throw Object.assign(new Error('not found'), { code: 404 }); return { data: structuredClone(remote.get(p.eventId)) }; },
      insert: async (p: any) => { writes.push({ op: 'insert', request: p }); const event = { ...structuredClone(p.requestBody), etag: 'v1', status: 'confirmed' };
        if (remote.has(event.id)) throw Object.assign(new Error('already exists'), { code: 409 });
        remote.set(event.id,event); if (lostInsert) { lostInsert=false; throw new Error('response lost'); } return { data: structuredClone(event) }; },
      patch: async (p: any, options: any) => { writes.push({ op: 'patch', request: p }); const event=remote.get(p.eventId);
        if (conflict || event.etag !== options.headers['If-Match']) throw Object.assign(new Error('changed'), { code: 412 });
        Object.assign(event, structuredClone(p.requestBody), { etag: 'v'+writes.length });
        if (lostPatch) { lostPatch=false; throw new Error('response lost'); } return { data: structuredClone(event) }; },
    } as any };
  return { deps, remote, bindings, writes, failList: ()=>{failList=true;}, lostInsert: ()=>{lostInsert=true;}, lostPatch: ()=>{lostPatch=true;}, conflict: ()=>{conflict=true;}, secondPage: (events: any[])=>{pageTwo=events;} };
}
function existing(id='manual') { return { id, etag:'manual-v1', summary:'Operator title', description:'C1097\nBring laptop', status:'confirmed',
  start:{dateTime:'2026-12-09T10:00:00+08:00'},end:{dateTime:'2026-12-09T16:30:00+08:00'},
  attendees:[{email:'trainer@example.test',responseStatus:'accepted'},{email:'external@example.test',responseStatus:'declined'}] }; }
test('MMS event uses actual session times; basic stage does not generate Meet or enrichment footer', async()=>{
  const f=fixture(); const out=await ensureBasicClassCalendar(base,f.deps,{notify:true});
  assert.equal(out.created,1); assert.equal(out.attendeesAdded,1); assert.equal(out.notificationRequests,1);
  const event=[...f.remote.values()][0]; assert.match(event.start.dateTime,/T10:00:00/); assert.match(event.end.dateTime,/T16:30:00/);
  assert.equal(event.description,'Course Title: Power Query\nCourse Code: C1097\nMMS Class ID: C004124');
  assert.equal(event.conferenceData,undefined); assert.doesNotMatch(event.description,/Auto-generated/);
  assert.equal(f.writes[0].request.sendUpdates,'none'); assert.equal(f.writes[1].request.sendUpdates,'all');
});
test('identical retry creates no event, attendee or notification',async()=>{
  const f=fixture();await ensureBasicClassCalendar(base,f.deps,{notify:true});const count=f.writes.length;
  const out=await ensureBasicClassCalendar(base,f.deps,{notify:true});assert.equal(f.writes.length,count);assert.equal(out.created,0);assert.equal(out.attendeesAdded,0);
});
test('lost insert response reconciles deterministic ID and never inserts another event',async()=>{
  const f=fixture();f.lostInsert();const first=await ensureBasicClassCalendar(base,f.deps);assert.equal(first.created,1);
  await ensureBasicClassCalendar(base,f.deps);assert.equal(f.remote.size,1);assert.equal(f.writes.filter(w=>w.op==='insert').length,1);
});
test('lost attendee response is observed on retry, without another invitation',async()=>{
  const f=fixture();f.lostPatch();const first=await ensureBasicClassCalendar(base,f.deps,{notify:true});assert.equal(first.errors,1);
  const second=await ensureBasicClassCalendar(base,f.deps,{notify:true});assert.equal(second.attendeesAdded,0);assert.equal(f.writes.filter(w=>w.op==='patch').length,1);
});
test('adopts unique legacy code/time event and preserves title, notes, manual guests and RSVP',async()=>{
  const f=fixture();f.remote.set('manual',existing());const out=await ensureBasicClassCalendar(base,f.deps);
  assert.equal(out.adopted,1);assert.equal(out.created,0);const e=f.remote.get('manual');assert.equal(e.summary,'Operator title');assert.equal(e.description,'C1097\nBring laptop');
  assert.deepEqual(e.attendees.slice(0,2),existing().attendees);
});
test('all pages must be read before deciding a candidate is unique',async()=>{
  const f=fixture();f.remote.set('one',existing('one'));f.secondPage([existing('two')]);
  const out=await ensureBasicClassCalendar(base,f.deps);assert.equal(out.reviews,1);assert.equal(f.writes.length,0);
});
test('inventory failure does not fall through to insert',async()=>{
  const f=fixture();f.failList();await assert.rejects(ensureBasicClassCalendar(base,f.deps));assert.equal(f.writes.length,0);
});
test('unmapped legacy event with the same class code and different hours is held instead of duplicated',async()=>{
  const f=fixture();const event=existing();event.start.dateTime='2026-12-09T09:30:00+08:00';f.remote.set('manual',event);
  const out=await ensureBasicClassCalendar(base,f.deps);assert.equal(out.created,0);assert.equal(out.reviews,1);assert.equal(f.writes.length,0);
});
test('unlabelled matching class title is review evidence, never permission to create a duplicate',async()=>{
  const f=fixture();const event=existing();event.summary='WSQ - Power Query';event.description='Operator notes';f.remote.set('manual',event);
  const out=await ensureBasicClassCalendar(base,f.deps);assert.equal(out.created,0);assert.equal(out.reviews,1);assert.equal(f.writes.length,0);
});
test('ambiguous duplicate candidates are held without write',async()=>{
  const f=fixture();f.remote.set('one',existing('one'));f.remote.set('two',existing('two'));
  const out=await ensureBasicClassCalendar(base,f.deps);assert.equal(out.reviews,1);assert.equal(f.writes.length,0);
});
test('an operational description owned by the separate reconciliation project is untouched',async()=>{
  const f=fixture();const event=existing();event.description+='\n<!-- TMS CLASS fixture -->';f.remote.set('manual',event);
  const out=await ensureBasicClassCalendar(base,f.deps);assert.equal(out.reviews,1);assert.equal(f.writes.length,0);assert.equal(f.bindings.size,0);
});
test('another class writer owner is held rather than adopted or duplicated',async()=>{
  const f=fixture();const event={...existing(),extendedProperties:{private:{lmsClassOwner:'other-class'}}};f.remote.set('manual',event);
  const out=await ensureBasicClassCalendar(base,f.deps);assert.equal(out.reviews,1);assert.equal(f.writes.length,0);
});
test('mismatching labelled run identity cannot be adopted',async()=>{
  const f=fixture();const e=existing();e.description='Course Code: C1097\nCourse Run ID: 999999';f.remote.set('manual',e);
  const out=await ensureBasicClassCalendar(base,f.deps);assert.equal(out.adopted,0);assert.equal(out.created,0);assert.equal(out.reviews,1);
});
test('conditional attendee conflict preserves independent change and reports reconciliation',async()=>{
  const f=fixture();f.remote.set('manual',existing());f.conflict();const out=await ensureBasicClassCalendar(base,f.deps);
  assert.equal(out.errors,1);assert.deepEqual(out.reasons,['calendar_event_changed']);assert.equal(f.remote.get('manual').attendees.length,2);
});
test('an incomplete guest list cannot be used to replace event attendees',async()=>{
  const f=fixture();f.remote.set('manual',{...existing(),attendeesOmitted:true});
  const out=await ensureBasicClassCalendar(base,f.deps);assert.equal(out.reviews,1);assert.equal(f.writes.length,0);assert.ok(out.reasons.includes('incomplete_guest_inventory'));
});
test('preview performs no Google or binding writes',async()=>{
  const f=fixture();const out=await ensureBasicClassCalendar(base,f.deps,{dryRun:true});assert.equal(out.created,1);assert.equal(f.writes.length,0);assert.equal(f.bindings.size,0);
});
test('withdrawal does not create a missing event',async()=>{
  const f=fixture();const out=await ensureBasicClassCalendar({...base,attendees:[],removeAttendees:['learner@example.test']},f.deps);
  assert.equal(out.reviews,1);assert.equal(f.writes.length,0);
});
test('explicit withdrawal preserves other guests and their responses',async()=>{
  const f=fixture();await ensureBasicClassCalendar(base,f.deps);const event=[...f.remote.values()][0];event.attendees.push(...existing().attendees);
  const out=await ensureBasicClassCalendar({...base,attendees:[],removeAttendees:['learner@example.test']},f.deps);
  assert.equal(out.attendeesRemoved,1);assert.deepEqual([...f.remote.values()][0].attendees,existing().attendees);
});
test('external schedule changes are held rather than overwritten',async()=>{
  const f=fixture();await ensureBasicClassCalendar(base,f.deps);const event=[...f.remote.values()][0];event.start.dateTime='2026-12-09T11:00:00+08:00';
  const out=await ensureBasicClassCalendar(base,f.deps);assert.equal(out.reviews,1);assert.ok(out.reasons.includes('mapped_schedule_changed'));
});
test('authoritative basic changes update an owned event and preserve enrichment',async()=>{
  const f=fixture();await ensureBasicClassCalendar(base,f.deps);const event=[...f.remote.values()][0];event.description+='\nCourseware/LMS: https://fixture.test/lmslogin';event.conferenceData={conferenceId:'existing-room'};
  const changed={...base,canUpdateBasicFields:true,title:'Updated Course Title',sessions:[{...base.sessions[0],endTime:'17:00'}]};
  const out=await ensureBasicClassCalendar(changed,f.deps,{notify:true});assert.equal(out.updated,1);assert.equal(out.created,0);
  const after=[...f.remote.values()][0];assert.match(after.summary,/Updated Course Title/);assert.match(after.end.dateTime,/17:00/);assert.match(after.description,/Courseware\/LMS/);assert.equal(after.conferenceData.conferenceId,'existing-room');
});
test('an individual booking cannot change shared class mode or venue',async()=>{
  const f=fixture();await ensureBasicClassCalendar(base,f.deps);const count=f.writes.length;
  const out=await ensureBasicClassCalendar({...base,attendees:['second@example.test'],sessions:[{...base.sessions[0],mode:'Virtual'}]},f.deps);
  assert.equal(out.reviews,1);assert.equal(f.writes.length,count);assert.ok(out.reasons.includes('booking_cannot_change_shared_class'));
});
test('MMS durable event reference adopts an unlabelled event without title guessing',async()=>{
  const f=fixture();const event=existing();event.description='Operator notes only';f.remote.set('manual',event);
  const out=await ensureBasicClassCalendar({...base,existingEventId:'manual'},f.deps);assert.equal(out.created,0);assert.equal(f.bindings.size,1);assert.equal(f.remote.size,1);
});
test('multi-day explicit sessions create one binding each and dedupe guest addresses',async()=>{
  const f=fixture();const out=await ensureBasicClassCalendar({...base,attendees:['learner@example.test','LEARNER@example.test'],sessions:[...base.sessions,{...base.sessions[0],key:'2026-12-11',date:'2026-12-11'}]},f.deps);
  assert.equal(out.created,2);assert.equal(f.bindings.size,2);assert.equal([...f.remote.values()][0].attendees.length,1);
});

const receipt: MmsCalendarReceipt = {orderId:1,orderItemId:2,productId:3,registrationNumber:'SG10001',modifiedAt:'2026-12-02 01:00:00',courseCode:'C1097',courseTitle:'Power Query',
  sourceStatus:'Received',startDate:'2026-12-09',endDate:'2026-12-09',externalRunId:null,person:{email:'learner@example.test',name:'Synthetic Learner'},
  sessions:[{startAt:'2026-12-09T10:00:00+08:00',endAt:'2026-12-09T16:30:00+08:00',deliveryMode:'Physical',venue:'Fixture Room'}],facts:{quantity:'1',courseDateLabel:'9 Dec 2026'},issues:[]};
const request: FeedRequest={schemaVersion:1,mode:'feed',target:{providerId:'fixture',siteKey:'sg',storeId:1,countryCode:'SG'},scan:'changes',limit:100,after:{modifiedAt:'2026-12-01 00:00:00',itemId:0}};
const page=()=>({schemaVersion:1,mode:'feed',target:request.target,scan:'changes',complete:true,hasMore:false,through:'2026-12-02 02:00:00',throughItemId:3,next:{modifiedAt:receipt.modifiedAt,itemId:2},receipts:[structuredClone(receipt)]});
test('valid complete feed page retains raw registration/payment stage',()=>{assert.equal(validateMmsFeedPage(page(),request).receipts[0].sourceStatus,'Received');});
const badFeedCases: Record<string,(p:any)=>void> = {scope:(p:any):void=>{p.target={...request.target,storeId:2};},complete:(p:any):void=>{p.complete=false;},
  cutoff:(p:any):void=>{p.through='2026-12-01 00:00:00';},cursor:(p:any):void=>{p.next.itemId=9;},order:(p:any):void=>{p.receipts.push({...receipt});},
  identity:(p:any):void=>{p.receipts[0].orderItemId=0;}};
for(const [label,change] of Object.entries(badFeedCases)) test(`invalid feed ${label} fails before persistence`,()=>{const p=page();change(p);assert.throws(()=>validateMmsFeedPage(p,request));});
test('HTTP redirect and credentials remain in transport headers; errors do not expose source body',async()=>{
  let observed:any;await assert.rejects(readMmsFeed('https://fixture.test/','private-fixture-key',request,async(url:any,init:any)=>{
    observed={url,init};return new Response('private error detail',{status:503});}),/mms_feed_http_503/);
  assert.equal(observed.init.redirect,'error');assert.equal(observed.init.headers['X-API-Key'],'private-fixture-key');assert.ok(!String(observed.url).includes('private-fixture-key'));
});
test('individual MMS booking resolves without creating a formal enrolment',()=>{
  const resolved=mmsBookingClass(receipt,'fixture','Room');assert.deepEqual(resolved.attendees,['learner@example.test']);assert.equal(resolved.courseRunId,undefined);assert.equal(resolved.sessions[0].startTime,'10:00');
});
test('group booking is held for individual identity',()=>{assert.throws(()=>mmsBookingClass({...receipt,facts:{quantity:'3'}},'fixture','Room'),/individual_learner/);});
test('single-day numeric labels use the feed verified date rather than a second date parser',()=>{
  const resolved=mmsBookingClass({...receipt,facts:{...receipt.facts,courseDateLabel:'09/12/2026'}},'fixture','Room');assert.equal(resolved.sessions[0].date,'2026-12-09');
});
test('range does not invent teaching days',()=>{assert.throws(()=>mmsBookingClass({...receipt,endDate:'2026-12-11',sessions:[],facts:{quantity:'1',courseDateLabel:'9-11 Dec 2026'}},'fixture','Room'),/exact_teaching_dates/);});
test('explicit nonconsecutive day list resolves exactly',()=>{
  const resolved=mmsBookingClass({...receipt,endDate:'2026-12-11',sessions:[],facts:{quantity:'1',courseDateLabel:'9/11 Dec 2026',courseStartTime:'10:00:00',courseEndTime:'16:30:00',deliveryLabels:{'Mode of Training':'Physical'}}},'fixture','Room');
  assert.deepEqual(resolved.sessions.map(s=>s.date),['2026-12-09','2026-12-11']);
});
test('unsupported old code remains explicit review evidence',()=>{assert.throws(()=>mmsBookingClass({...receipt,courseCode:'P123'},'fixture','Room'),/unsupported_course_code/);});
