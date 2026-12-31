import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureBasicClassCalendar, type BasicCalendarClass, type BasicBinding, type BasicCalendarDependencies } from '../lib/calendar/basicClassCalendar';
import { validateMmsFeedPage, readMmsFeed, mmsCalendarStartsOnOrAfter, type FeedRequest, type MmsCalendarReceipt } from '../lib/calendar/mmsRegistrationFeed';
import { currentMmsBooking, mmsBookingClass, pendingFundedCalendar } from '../lib/calendar/mmsCalendarResolution';
import { ssgCalendarSessions } from '../lib/calendar/ssgCalendarSchedule';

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
      createEvent: async (p: any) => { writes.push({ op: 'insert', request: p }); const event = { ...structuredClone(p.requestBody), etag: 'v1', status: 'confirmed' };
        if (remote.has(event.id)) throw Object.assign(new Error('already exists'), { code: 409 });
        remote.set(event.id,event); if (lostInsert) { lostInsert=false; throw new Error('response lost'); } return { data: structuredClone(event) }; },
      applyPatch: async (p: any, options: any) => { writes.push({ op: 'patch', request: p }); const event=remote.get(p.eventId);
        if (conflict || event.etag !== options.headers['If-Match']) throw Object.assign(new Error('changed'), { code: 412 });
        Object.assign(event, structuredClone(p.requestBody), { etag: 'v'+writes.length });
        if (lostPatch) { lostPatch=false; throw new Error('response lost'); } return { data: structuredClone(event) }; },
    } as any };
  return { deps, remote, bindings, writes, failList: ()=>{failList=true;}, lostInsert: ()=>{lostInsert=true;}, lostPatch: ()=>{lostPatch=true;}, conflict: ()=>{conflict=true;}, secondPage: (events: any[])=>{pageTwo=events;} };
}
function existing(id='manual') { return { id, etag:'manual-v1', summary:'Operator title', description:'C1097\nBring laptop', status:'confirmed',
  start:{dateTime:'2026-12-09T10:00:00+08:00'},end:{dateTime:'2026-12-09T16:30:00+08:00'},
  attendees:[{email:'trainer@example.test',responseStatus:'accepted'},{email:'external@example.test',responseStatus:'declined'}] }; }
test('funded intake reuses one parent for non-consecutive teaching days with different SSG hours', async () => {
  const f = fixture();
  const input: BasicCalendarClass = { ...base, key: 'funded-series', courseCode: 'TGS-2023036653', mmsClassId: undefined,
    courseRunId: '1513627', usesSsgSchedule: true, canUpdateBasicFields: true,
    sessions: [base.sessions[0], { ...base.sessions[0], key: '2026-12-12', date: '2026-12-12', startTime: '18:00', endTime: '21:00' }] };
  const getParent = () => [...f.remote.values()].find(event => event.recurrence?.length);
  const expand = (parent: any) => {
    if (!parent) return [];
    const starts = [parent.start.dateTime, ...input.sessions.slice(1).map(session => `${session.date}T${session.startTime}:00+08:00`)];
    return starts.map((dateTime, index) => {
      const id = `${parent.id}_${index + 1}`;
      const edited = f.remote.get(id);
      const occurrence = { ...parent, id, recurrence: undefined, recurringEventId: parent.id, originalStartTime: { dateTime },
        start: { dateTime }, end: { dateTime: new Date(Date.parse(dateTime) + 6.5 * 3600000).toISOString() } };
      const value = edited || occurrence;
      f.remote.set(id, value);
      return structuredClone(value);
    });
  };
  const events = f.deps.events as any;
  events.list = async () => ({ data: { items: expand(getParent()) } });
  events.instances = async () => ({ data: { items: expand(getParent()) } });
  const originalPatch = events.applyPatch;
  events.applyPatch = async (request: any, options: any) => {
    if (request.requestBody.conferenceData?.createRequest) {
      request.requestBody.conferenceData = { entryPoints: [{ entryPointType: 'video', uri: 'https://meet.google.com/abc-defg-hij' }] };
    }
    return originalPatch(request, options);
  };
  const first = await ensureBasicClassCalendar(input, f.deps);
  assert.equal(first.created, 1);
  assert.equal(first.eventIds.length, 2);
  assert.deepEqual(getParent().recurrence, ['RDATE:20261212T100000Z']);
  const secondDay = f.remote.get(first.eventIds[1]);
  assert.match(secondDay.end.dateTime, /T21:00:00/);
  assert.equal(secondDay.conferenceData.entryPoints[0].uri, 'https://meet.google.com/abc-defg-hij');
  secondDay.attendees.push({ email: 'guest@example.test', responseStatus: 'accepted' });
  const writesBeforePreview = f.writes.length;
  const preview = await ensureBasicClassCalendar({ ...input, attendees: ['next@example.test'] }, f.deps, { dryRun: true });
  assert.deepEqual(preview.eventIds, first.eventIds);
  assert.equal(preview.attendeesAdded, 2);
  assert.equal(f.writes.length, writesBeforePreview);
  const repeated = await ensureBasicClassCalendar({ ...input, attendees: ['next@example.test'] }, f.deps);
  assert.deepEqual(repeated.eventIds, first.eventIds);
  assert.equal(f.writes.filter(write => write.op === 'insert').length, 1);
  assert.equal(getParent().attendees.some((guest: any) => guest.email === 'next@example.test'), true);
  for (const eventId of repeated.eventIds) {
    assert.equal(f.remote.get(eventId).attendees.some((guest: any) => guest.email === 'next@example.test'), true);
  }
  assert.equal(secondDay.attendees.find((guest: any) => guest.email === 'guest@example.test').responseStatus, 'accepted');
  assert.ok([...f.bindings.values()].every(binding => binding.seriesId === getParent().id));
});
test('catch-up uses the effective class start date, including transfers, independently of the booking date',()=>{
  const scope = (values: Partial<MmsCalendarReceipt>) => mmsCalendarStartsOnOrAfter(currentMmsBooking({
    modifiedAt: '2015-01-01 00:00:00', startDate: '2015-01-24', endDate: '2015-01-24', facts: { quantity: '1' }, ...values,
  } as MmsCalendarReceipt), '2026-12-04');
  assert.equal(scope({}), false);
  assert.equal(scope({ startDate: null }), false);
  assert.equal(scope({ startDate: '2026-12-03', endDate: '2026-12-05' }), false);
  assert.equal(scope({ startDate: '2026-12-04' }), true);
  assert.equal(scope({ startDate: '2099-01-01' }), true);
  assert.equal(scope({ startDate: '2026-12-03', modifiedAt: '2026-12-04 01:30:00' }), false);
  assert.equal(scope({ facts: { quantity: '1', currentAssignment: { schedule: { startDate: '2026-12-10' } } } }), true);
  assert.equal(scope({ startDate: '2026-12-10', facts: { quantity: '1', currentAssignment: { schedule: { startDate: '2026-12-03' } } } }), false);
});

test('Admin Calendar sync creates only selected missing class days and reuses the run meeting', async () => {
  const f = fixture();
  const input: BasicCalendarClass = {
    ...base, key: 'scoped-sync', title: 'Calendar Sync', courseCode: 'TGS-2023036653', mmsClassId: undefined,
    courseRunId: '1513627', usesSsgSchedule: true, canUpdateBasicFields: true,
    sessions: ['2026-12-30', '2027-01-04', '2027-02-02'].map(date => ({ ...base.sessions[0], key: date, date })),
  };
  const original = {
    ...existing('already-on-calendar'),
    description: 'Course Code: TGS-2023036653\nCourse Run ID: 1513627\nTrainer notes',
    start: { dateTime: '2026-12-30T10:15:00+08:00' }, end: { dateTime: '2026-12-30T16:45:00+08:00' },
    conferenceData: {
      conferenceSolution: { key: { type: 'hangoutsMeet' } },
      entryPoints: [{ entryPointType: 'video', uri: 'https://meet.google.com/abc-defg-hij' }],
    },
  };
  f.remote.set(original.id, structuredClone(original));
  f.deps.events.instances = (async () => assert.fail('A partial sync must not expand or rewrite a series')) as any;
  const options = { missingDates: new Set(['2026-12-30', '2027-01-04']) };
  const result = await ensureBasicClassCalendar(input, f.deps, options);
  assert.equal(result.created, 1);
  assert.equal(result.attendeesAdded, 1);
  assert.equal(result.eventIds.length, 2);
  assert.equal(f.writes.length, 1);
  const insert = f.writes[0];
  assert.equal(insert.op, 'insert');
  assert.equal(insert.request.sendUpdates, 'none');
  assert.equal(insert.request.requestBody.summary, 'Day 2 - WSQ - Calendar Sync');
  assert.equal(insert.request.requestBody.start.dateTime, '2027-01-04T10:00:00+08:00');
  assert.equal(insert.request.requestBody.recurrence, undefined);
  assert.deepEqual(insert.request.requestBody.conferenceData, original.conferenceData);
  assert.deepEqual(f.remote.get(original.id), original);
  assert.deepEqual([...f.bindings.keys()], ['2027-01-04']);
  const retry = await ensureBasicClassCalendar(input, f.deps, options);
  assert.equal(retry.eventIds.length, 2);
  assert.equal(f.writes.length, 1);
});

test('MMS event uses actual session times; basic stage does not generate Meet or enrichment footer', async()=>{
  const f=fixture(); const out=await ensureBasicClassCalendar(base,f.deps,{notify:true});
  assert.equal(out.created,1); assert.equal(out.attendeesAdded,1); assert.equal(out.notificationRequests,0); // learners are never notified (rule 2026-12-14)
  const event=[...f.remote.values()][0]; assert.match(event.start.dateTime,/T10:00:00/); assert.match(event.end.dateTime,/T16:30:00/);
  assert.equal(event.description,'Course Title: Power Query\nCourse Code: C1097\nMMS Class ID: C004124');
  assert.equal(event.conferenceData,undefined); assert.doesNotMatch(event.description,/Auto-generated/);
  assert.equal(f.writes[0].request.sendUpdates,'none'); assert.equal(f.writes[1].request.sendUpdates,'none');
});
test('C-course registrations write one MMS class ID and keep joining details', async () => {
  const f = fixture();
  const input = {
    ...base,
    registrationFirst: true,
    bookingDetails: 'Booking schedule: 9/11 Dec\nBooking time: 10:00am - 4:30pm\nBooking delivery: Physical\nBooking meeting link: https://meet.google.com/abc-defg-hij',
    sessions: [base.sessions[0], { ...base.sessions[0], key: '2026-12-11', date: '2026-12-11' }],
  };

  const first = await ensureBasicClassCalendar(input, f.deps);
  assert.equal(first.created, 2);
  for (const event of f.remote.values()) {
    assert.equal(event.description, 'Course Title: Power Query\nCourse Code: C1097\nMMS Class ID: C004124\nBooking meeting link: https://meet.google.com/abc-defg-hij');
    assert.equal(event.attendees[0].email, 'learner@example.test');
  }
  const retry = await ensureBasicClassCalendar(input, f.deps);
  assert.equal(retry.created, 0);
  assert.equal(retry.attendeesAdded, 0);
});
test('C-course registrations omit an unavailable MMS class ID and reuse a corrected legacy event', async () => {
  const input = { ...base, registrationFirst: true, mmsClassId: undefined };
  const f = fixture();
  await ensureBasicClassCalendar(input, f.deps);
  assert.equal([...f.remote.values()][0].description, 'Course Title: Power Query\nCourse Code: C1097');

  const g = fixture();
  g.remote.set('legacy', {
    ...existing('legacy'),
    summary: 'Power Query (C004124)',
    description: 'Course Title: Power Query\nCourse Code: C1097\nMMS Class ID: C004124\nCourseware/LMS: https://example.test/lmslogin',
  });
  const adopted = await ensureBasicClassCalendar({ ...input, mmsClassId: 'C004124' }, g.deps);
  assert.equal(adopted.adopted, 1);
  assert.equal(adopted.created, 0);
  assert.deepEqual(adopted.eventIds, ['legacy']);
});
test('identical retry creates no event, attendee or notification',async()=>{
  const f=fixture();await ensureBasicClassCalendar(base,f.deps,{notify:true});const count=f.writes.length;
  const out=await ensureBasicClassCalendar(base,f.deps,{notify:true});assert.equal(f.writes.length,count);assert.equal(out.created,0);assert.equal(out.attendeesAdded,0);
});

test('new events label only Virtual and retain WSQ and Day N wording without changing session modes',async()=>{
  const cases: { mode: 'Physical'|'Hybrid'|'Virtual';courseCode:string;single:string;days:string[] }[]=[
    {mode:'Physical',courseCode:'C1097',single:'Power Query',days:['Day 1 - Power Query','Day 2 - Power Query']},
    {mode:'Hybrid',courseCode:'C1097',single:'Power Query',days:['Day 1 - Power Query','Day 2 - Power Query']},
    {mode:'Virtual',courseCode:'C1097',single:'[VIRTUAL] Power Query',days:['Day 1 - [VIRTUAL] Power Query','Day 2 - [VIRTUAL] Power Query']},
    {mode:'Physical',courseCode:'TGS-2025052468',single:'WSQ - Power Query',days:['Day 1 - WSQ - Power Query','Day 2 - WSQ - Power Query']},
    {mode:'Hybrid',courseCode:'TGS-2025052468',single:'WSQ - Power Query',days:['Day 1 - WSQ - Power Query','Day 2 - WSQ - Power Query']},
    {mode:'Virtual',courseCode:'TGS-2025052468',single:'[VIRTUAL] WSQ - Power Query',days:['[VIRTUAL] Day 1 - WSQ - Power Query','[VIRTUAL] Day 2 - WSQ - Power Query']},
  ];
  for (const {mode,courseCode,single,days} of cases) for (const titles of [[single],days]) {
    const f=fixture();
    const sessions=[{...base.sessions[0],mode},{...base.sessions[0],mode,key:'2026-12-11',date:'2026-12-11'}].slice(0,titles.length);
    const out=await ensureBasicClassCalendar({...base,courseCode,sessions},f.deps);
    assert.equal(out.errors,0);assert.equal(out.created,titles.length);
    assert.deepEqual([...f.remote.values()].map(event=>event.summary),titles);
    for (const event of f.remote.values()) {
      assert.equal(event.location,mode==='Virtual'?'Virtual Classroom':'Fixture Room');
    }
    assert.deepEqual(sessions.map(s=>s.mode),titles.map(()=>mode));
  }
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
test('upcoming feed confirms the same start-date cutoff on every page', () => {
  const upcoming: FeedRequest = { ...request, scan: 'upcoming', classStartFrom: '2026-12-04' };
  const response = { ...page(), scan: 'upcoming', classStartFrom: '2026-12-04' };
  assert.equal(validateMmsFeedPage(response, upcoming).classStartFrom, upcoming.classStartFrom);
  assert.throws(() => validateMmsFeedPage({ ...response, classStartFrom: undefined }, upcoming), /invalid_mms_feed_page/);
  assert.throws(() => validateMmsFeedPage({ ...response, classStartFrom: '2026-12-05' }, upcoming), /invalid_mms_feed_page/);
});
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
test('group booking invites the supplied address and records a warning',()=>{
  const resolved=mmsBookingClass({...receipt,facts:{quantity:'3'}},'fixture','Room');assert.deepEqual(resolved.attendees,['learner@example.test']);
  assert.ok(resolved.warnings?.includes('group_booking_address_used'));
  assert.throws(()=>mmsBookingClass({...receipt,person:{email:null,name:'Missing'}},'fixture','Room'),/valid_booking_email_required/);
});
test('single-day numeric labels use the feed verified date rather than a second date parser',()=>{
  const resolved=mmsBookingClass({...receipt,facts:{...receipt.facts,courseDateLabel:'09/12/2026'}},'fixture','Room');assert.equal(resolved.sessions[0].date,'2026-12-09');
});
test('an uncertain range creates one provisional span rather than invented teaching days',()=>{
  const resolved=mmsBookingClass({...receipt,endDate:'2026-12-11',sessions:[],facts:{quantity:'1',courseDateLabel:'9-11 Dec 2026',courseStartTime:'09:30',courseEndTime:'18:30'}},'fixture','Room');
  assert.equal(resolved.sessions.length,1);assert.equal(resolved.sessions[0].endDate,'2026-12-11');assert.ok(resolved.warnings?.includes('booking_date_range_for_human_review'));
});
test('explicit nonconsecutive day list resolves exactly',()=>{
  const resolved=mmsBookingClass({...receipt,endDate:'2026-12-11',sessions:[],facts:{quantity:'1',courseDateLabel:'9/11 Dec 2026',courseStartTime:'10:00:00',courseEndTime:'16:30:00',deliveryLabels:{'Mode of Training':'Physical'}}},'fixture','Room');
  assert.deepEqual(resolved.sessions.map(s=>s.date),['2026-12-09','2026-12-11']);
});
test('legacy P/TPG/K codes can create class events from booking details',()=>{
  for(const courseCode of ['P123','TPG-123','K456'])assert.equal(mmsBookingClass({...receipt,courseCode},'fixture','Room').courseCode,courseCode);
});

const funded: BasicCalendarClass = { ...base, key:'lms:funded',courseCode:'TGS-2025052468',courseRunId:'1464483',mmsClassId:undefined,
  title:'Example Course',canUpdateBasicFields:true,usesSsgSchedule:true,
  sessions:[{...base.sessions[0],startTime:'09:15',endTime:'18:00'}] };
const fundedLegacy = (id='legacy') => ({...existing(id),summary:'*Example Course',description:'TGS-2025052468\nBring laptop',
  start:{dateTime:'2026-12-09T09:30:00+08:00'},end:{dateTime:'2026-12-09T18:30:00+08:00'},
  conferenceData:{conferenceId:'existing-meet'},location:'Existing venue'});
test('same code/title/start date adopts the legacy event and uses SSG hours, preserving other fields',async()=>{
  const f=fixture();const before=fundedLegacy();f.remote.set('legacy',structuredClone(before));
  const out=await ensureBasicClassCalendar(funded,f.deps,{notify:true});
  assert.equal(out.adopted,1);assert.equal(out.created,0);assert.equal(out.updated,1);assert.equal(out.reviews,0);
  const event=f.remote.get('legacy');assert.equal(event.start.dateTime,'2026-12-09T09:15:00+08:00');assert.equal(event.end.dateTime,'2026-12-09T18:00:00+08:00');
  for(const field of ['summary','description','conferenceData','location'] as const)assert.deepEqual(event[field],before[field]);
  assert.deepEqual(event.attendees.slice(0,2),before.attendees);assert.equal(f.writes.filter(w=>w.op==='insert').length,0);
  const writes=f.writes.length;await ensureBasicClassCalendar(funded,f.deps,{notify:true});assert.equal(f.writes.length,writes);
});
test('SSG time preview reports correction without Calendar or binding mutation',async()=>{
  const f=fixture();f.remote.set('legacy',fundedLegacy());const before=structuredClone(f.remote.get('legacy'));
  const out=await ensureBasicClassCalendar(funded,f.deps,{dryRun:true});assert.equal(out.updated,1);assert.equal(out.created,0);
  assert.equal(f.writes.length,0);assert.equal(f.bindings.size,0);assert.deepEqual(f.remote.get('legacy'),before);
});
test('different title, explicit different run or duplicate class events are held without rescheduling or inserting',async()=>{
  for(const kind of ['title','run','duplicate']){
    const f=fixture();const event=fundedLegacy();if(kind==='title')event.summary='Other Course';
    if(kind==='run')event.description+='\nCourse Run ID: 999999';f.remote.set('legacy',event);
    if(kind==='duplicate')f.remote.set('second',{...fundedLegacy('second'),start:{dateTime:'2026-12-09T09:15:00+08:00'},end:{dateTime:'2026-12-09T18:00:00+08:00'}});
    const out=await ensureBasicClassCalendar(funded,f.deps);assert.equal(out.reviews,1,kind);assert.equal(out.created,0,kind);assert.equal(f.writes.length,0,kind);
  }
});
test('SSG correction retains independent venue/title edits on a bound event',async()=>{
  const f=fixture();await ensureBasicClassCalendar(funded,f.deps);
  const event=[...f.remote.values()][0];event.location='Operator venue';event.description+='\nOperator notes';
  event.start.dateTime='2026-12-09T09:30:00+08:00';event.end.dateTime='2026-12-09T18:30:00+08:00';
  const out=await ensureBasicClassCalendar(funded,f.deps);assert.equal(out.updated,1);assert.equal(out.reviews,0);
  assert.equal(event.location,'Operator venue');assert.match(event.description,/Operator notes/);assert.match(event.start.dateTime,/09:15/);
});
test('recurring legacy class uses the real series start date and corrects each teaching day',async()=>{
  const f=fixture();const first=fundedLegacy();const second={...fundedLegacy('second'),summary:'*Day 2 - Example Course',
    start:{dateTime:'2026-12-11T09:30:00+08:00'},end:{dateTime:'2026-12-11T18:30:00+08:00'}};
  f.remote.set('series',{...first,id:'series'});f.remote.set('legacy',{...first,recurringEventId:'series'});f.remote.set('second',{...second,recurringEventId:'series'});
  // Calendar list(singleEvents=true) returns occurrences, not their parent.
  const list=f.deps.events.list;f.deps.events.list=(async(...args:any[])=>{const page=await (list as any)(...args);page.data.items=page.data.items.filter((e:any)=>e.id!=='series');return page;}) as any;
  const input={...funded,sessions:[...funded.sessions,{...funded.sessions[0],key:'2026-12-11',date:'2026-12-11'}]};
  const out=await ensureBasicClassCalendar(input,f.deps);assert.equal(out.updated,2);assert.equal(out.created,0);assert.equal(out.reviews,0);
  assert.match(f.remote.get('second').start.dateTime,/09:15/);
  const g=fixture();g.remote.set('series',{...first,id:'series',start:{dateTime:'2026-12-08T09:30:00+08:00'}});
  g.remote.set('legacy',{...first,recurringEventId:'series'});g.deps.events.list=(async()=>({data:{items:[g.remote.get('legacy')]}})) as any;
  const held=await ensureBasicClassCalendar(funded,g.deps);assert.equal(held.reviews,1);assert.equal(g.writes.length,0);
});
test('SSG unavailable/invalid session facts never produce guessed hours or invented teaching days',()=>{
  const rows=[{startDate:'20261209',endDate:'20261209',startTime:'09:15',endTime:'13:15'},
    {startDate:'20261209',endDate:'20261209',startTime:'14:00',endTime:'18:00'},
    {startDate:'20261211',endDate:'20261211',startTime:'10:00',endTime:'17:00'},
    {startDate:'20261210',startTime:'09:00',endTime:'18:00',deleted:true}];
  const sessions=ssgCalendarSessions(rows,'Physical','Room');assert.deepEqual(sessions.map(s=>[s.date,s.startTime,s.endTime]),[['2026-12-09','09:15','18:00'],['2026-12-11','10:00','17:00']]);
  for(const raw of [[],null,[{...rows[0],startDate:'20260230'}],[{...rows[0],endTime:'08:00'}],[{...rows[0],endDate:'20261210'}]])
    assert.throws(()=>ssgCalendarSessions(raw,'Physical','Room'),/ssg_session_schedule_requires_review/);
});

test('Physical and Virtual applicants join the same event without changing its existing delivery or venue',async()=>{
  const f=fixture();const first=mmsBookingClass(receipt,'fixture','Room');await ensureBasicClassCalendar(first,f.deps);
  const second=mmsBookingClass({...receipt,person:{email:'virtual@example.test',name:'Virtual'},sessions:receipt.sessions.map(s=>({...s,deliveryMode:'Virtual'}))},'fixture','Room');
  assert.equal(second.key,first.key);const event=[...f.remote.values()][0],title=event.summary,venue=event.location;
  const out=await ensureBasicClassCalendar(second,f.deps);assert.equal(out.attendeesAdded,1);assert.equal(out.reviews,0);assert.equal(f.remote.size,1);
  assert.equal(event.summary,title);assert.equal(event.location,venue);assert.ok(event.attendees.some((a:any)=>a.email==='virtual@example.test'));
  assert.ok(out.warnings.includes('event_delivery_or_venue_for_human_review'));
});
test('missing SSG and hours can create an all-day provisional span, with blank Class ID and supplied email',async()=>{
  const f=fixture();const input=mmsBookingClass({...receipt,courseCode:'TGS-2025052468',endDate:'2026-12-11',sessions:[],facts:{quantity:'2',courseDateLabel:'9-11 Dec 2026'}},'fixture','Room');
  const out=await ensureBasicClassCalendar(input,f.deps);assert.equal(out.created,1);assert.equal(out.attendeesAdded,1);assert.equal(out.errors,0);
  const event=[...f.remote.values()][0];assert.equal(event.start.date,'2026-12-09');assert.equal(event.end.date,'2026-12-12');
  assert.match(event.description,/Class ID: \n/);assert.match(event.description,/Booking schedule: 9-11 Dec/);assert.equal(event.attendees[0].email,'learner@example.test');
  const verified={...input,usesSsgSchedule:true,canUpdateBasicFields:true,courseRunId:'1464483',sessions:[{...base.sessions[0],startTime:'09:15',endTime:'18:00'}]};
  const correction=await ensureBasicClassCalendar(verified,f.deps);assert.equal(correction.created,0);assert.equal(correction.updated,1);assert.equal(f.remote.size,1);assert.match(event.start.dateTime,/09:15/);assert.equal(event.start.date,null);
});
test('duplicate matching events select one stable canonical event and continue invitations',async()=>{
  const f=fixture();const input=mmsBookingClass(receipt,'fixture','Room');
  const event={...existing('z'),summary:'Power Query'};f.remote.set('z',event);f.remote.set('a',{...event,id:'a'});
  const out=await ensureBasicClassCalendar(input,f.deps);assert.equal(out.adopted,1);assert.equal(out.attendeesAdded,1);assert.equal(out.reviews,0);assert.equal(out.created,0);
  assert.ok(out.warnings.includes('duplicate_events_for_human_review'));assert.ok(f.remote.get('a').attendees.some((a:any)=>a.email==='learner@example.test'));
  assert.equal(f.remote.get('z').attendees.length,2);const count=f.writes.length;await ensureBasicClassCalendar(input,f.deps);assert.equal(f.writes.length,count);
});
test('unresolved funded bookings share an all-day Google event labelled Pending until SSG verifies the run', async () => {
  const f = fixture();
  const events = f.deps.events as any;
  const patch = events.applyPatch;
  const meetLink = 'https://meet.google.com/abc-defg-hij';
  let conferenceRequests = 0;
  events.applyPatch = async (request: any, options: any) => {
    if (request.requestBody.conferenceData?.createRequest) {
      conferenceRequests++;
      assert.equal(request.conferenceDataVersion, 1);
      assert.equal(request.sendUpdates, 'none');
      request.requestBody.conferenceData = { entryPoints: [{ entryPointType: 'video', uri: meetLink }] };
    }
    return patch(request, options);
  };
  const booking = { courseCode: funded.courseCode, title: funded.title, startDate: '2026-12-09', endDate: '2026-12-11' };
  const pending = pendingFundedCalendar({ ...booking, email: 'direct@example.test' });
  const first = await ensureBasicClassCalendar(pending, f.deps);
  assert.equal(first.created, 1);
  const eventId = first.eventIds[0];
  const created = f.remote.get(eventId);
  assert.match(created.description, /^Course Run ID: Pending$/m);
  assert.equal(created.start.date, '2026-12-09');
  assert.equal(created.end.date, '2026-12-12');
  assert.deepEqual(created.attendees.map((guest: { email: string }) => guest.email), ['direct@example.test']);
  assert.equal(first.meetLink, meetLink);
  assert.ok(created.description.includes(`Google Meet: ${meetLink}`));
  assert.match(created.description, /\*Autogenerated by LMS : .* SGT$/);

  // Upgrade an older provisional event with a blank ID and add a second booking without duplicating it.
  created.description = created.description.replace('Course Run ID: Pending', 'Course Run ID:');
  const second = await ensureBasicClassCalendar(pendingFundedCalendar({ ...booking, title: `CASL - ${booking.title}`, email: 'storefront@example.test' }), f.deps);
  assert.equal(second.created, 0);
  assert.deepEqual(second.eventIds, [eventId]);
  assert.match(created.description, /^Course Run ID: Pending$/m);
  assert.equal(second.meetLink, meetLink);
  assert.equal(conferenceRequests, 1);

  const verified = await ensureBasicClassCalendar({ ...funded, key: pending.key, attendees: pending.attendees }, f.deps);
  assert.equal(verified.created, 0);
  assert.deepEqual(verified.eventIds, [eventId]);
  assert.match(created.description, new RegExp(`^Course Run ID: ${funded.courseRunId}$`, 'm'));
  assert.ok(created.start.dateTime);
  assert.equal(created.attendees.length, 2);
});
test('a verified booking joins its own run and leaves a conflicting run untouched',async()=>{
  const f=fixture();const input={...funded,registrationFirst:true,classStartDate:'2026-12-09'};
  const event={...fundedLegacy(),description:'Course Code: TGS-2025052468\nCourse Run ID: 999999\nhttps://meet.google.com/abc-defg-hij\nhttps://meet.google.com/klm-nopq-rst',
    extendedProperties:{private:{lmsClassOwner:'external-owner'}},conferenceData:{conferenceId:'keep-this'}};
  f.remote.set('legacy',structuredClone(event));const out=await ensureBasicClassCalendar(input,f.deps);assert.equal(out.created,1);assert.equal(out.attendeesAdded,1);assert.equal(out.reviews,0);
  assert.deepEqual(f.remote.get('legacy').conferenceData,event.conferenceData);assert.equal(f.remote.get('legacy').description,event.description);assert.equal(f.remote.get('legacy').start.dateTime,event.start.dateTime);
  assert.deepEqual(f.remote.get('legacy').attendees,event.attendees);
});
test('a current transfer assignment receives the invitation without silently moving other guests',()=>{
  const input=mmsBookingClass({...receipt,facts:{...receipt.facts,currentAssignment:{schedule:{startDate:'2026-12-12',endDate:'2026-12-13',startTime:'11:00',endTime:'17:00',mode:'Virtual'}}}},'fixture','Room');
  assert.equal(input.classStartDate,'2026-12-12');assert.equal(input.sessions[0].date,'2026-12-12');assert.deepEqual(input.attendees,['learner@example.test']);assert.ok(input.warnings?.includes('current_transfer_assignment_used'));
  const venue='V'.repeat(1500);
  const detailed=mmsBookingClass({...receipt,facts:{...receipt.facts,currentAssignment:{schedule:{startDate:'2026-12-12',endDate:'2026-12-15',startTime:'11:00',endTime:'17:00',deliveryMode:'Virtual',meetingUrl:'https://meet.google.com/abc-defg-hij',
    sessions:[{startAt:'2026-12-12T03:00:00Z',endAt:'2026-12-12T09:00:00Z',deliveryMode:'Virtual',venue},
      {startAt:'2026-12-15T11:00:00+08:00',endAt:'2026-12-15T17:00:00+08:00',deliveryMode:'Virtual',venue}]}}}},'fixture','Room');
  assert.deepEqual(detailed.sessions.map(s=>s.date),['2026-12-12','2026-12-15']);assert.equal(detailed.sessions[0].venue,venue);assert.match(detailed.bookingDetails!,/https:\/\/meet.google.com\/abc-defg-hij/);
});
test('missing usable start date or booking email remains a visible correctable technical failure',()=>{
  assert.throws(()=>mmsBookingClass({...receipt,startDate:null},'fixture','Room'),/booking_start_date_required/);
  assert.throws(()=>mmsBookingClass({...receipt,person:{email:'not-an-email',name:'Invalid'}},'fixture','Room'),/valid_booking_email_required/);
});

test('a repurposed mapped event cannot trap a booking in repeated insert conflicts',async()=>{
  const f=fixture(),input=mmsBookingClass(receipt,'fixture','Room');await ensureBasicClassCalendar(input,f.deps);
  const old=[...f.remote.values()][0];old.description='Course Code: C9999';old.summary='Different course';
  const out=await ensureBasicClassCalendar(input,f.deps);assert.equal(out.created,1);assert.equal(out.attendeesAdded,1);assert.equal(out.errors,0);assert.equal(f.remote.size,2);
  assert.equal(old.summary,'Different course');assert.ok(out.warnings.includes('mapped_identity_for_human_review'));
  const again=await ensureBasicClassCalendar(input,f.deps);assert.equal(again.created,0);assert.equal(again.attendeesAdded,0);assert.equal(f.remote.size,2);
});

// User rule, 2026-12-21: a Direct Application learner is always on the class's Google event. A live TMS
// class whose mapped event was cancelled on Google gets a new event (Google follows the TMS, one way).
test('a cancelled Google event of a live TMS class with a learner is replaced by a new event', async () => {
  const f = fixture();
  const live: BasicCalendarClass = { ...base, key: 'tms:live-class', courseCode: 'TGS-2023036653', mmsClassId: undefined,
    courseRunId: '1499213', lmsRunId: '11111111-1111-4111-8111-111111111111' };
  const first = await ensureBasicClassCalendar(live, f.deps);
  assert.equal(first.created, 1);
  const oldId = first.eventIds[0];
  f.remote.get(oldId).status = 'cancelled';
  // Nobody to add: the cancelled event is left for staff, nothing is written.
  const idle = await ensureBasicClassCalendar({ ...live, attendees: [] }, f.deps);
  assert.deepEqual(idle.reasons, ['mapped_event_cancelled']);
  assert.equal(f.writes.filter(w => w.op === 'insert').length, 1);
  // A dry run reports the new event and writes nothing.
  const preview = await ensureBasicClassCalendar(live, f.deps, { dryRun: true });
  assert.equal(preview.created, 1);
  assert.equal(f.writes.filter(w => w.op === 'insert').length, 1);
  const again = await ensureBasicClassCalendar(live, f.deps);
  assert.equal(again.created, 1);
  const newId = again.eventIds[0];
  assert.notEqual(newId, oldId);
  assert.equal(f.remote.get(newId).status, 'confirmed');
  assert.equal(f.remote.get(newId).attendees.some((g: any) => g.email === 'learner@example.test'), true);
  assert.equal(f.remote.get(oldId).status, 'cancelled', 'the cancelled event is kept, never deleted');
  assert.equal(f.bindings.get(live.sessions[0].key)!.replacesEventId, oldId);
  for (const write of f.writes) assert.equal(write.request.sendUpdates, 'none');
  const repeat = await ensureBasicClassCalendar(live, f.deps);
  assert.equal(repeat.created, 0);
  assert.deepEqual(repeat.eventIds, [newId]);
});
