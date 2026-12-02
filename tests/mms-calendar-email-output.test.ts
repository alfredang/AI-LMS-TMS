import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';

const fixtureRequire=createRequire(path.join(process.cwd(),'tests/mms-calendar-email-output.test.ts'));
const states=new Map<string,string>();const remote=new Set<string>();let appends=0;let appendMode:'ok'|'lost-committed'|'unknown'='ok';
const db={query:async(sql:string,params:any[])=>{
  if(sql.startsWith('SELECT email'))return{rows:[...states].filter(([,state])=>state!=='delivered').map(([email,state])=>({email,state}))};
  for(const address of params[1])states.set(address,sql.includes("state='uncertain'")?'uncertain':'delivered');return{rows:[]};
}};
const install=(name:string,exports:any)=>{const id=fixtureRequire.resolve(name);fixtureRequire.cache[id]={id,filename:id,loaded:true,exports}as any;};
install('../lib/db',{__esModule:true,default:db});
install('../lib/google-auth/googleAuth',{getGoogleCredentials:async()=>({clientId:'fixture',clientSecret:'fixture',refreshToken:'fixture'})});
install('googleapis',{google:{auth:{OAuth2:class{setCredentials(){}}},sheets:()=>({spreadsheets:{values:{
  get:async()=>({data:{values:[...remote].map(email=>[email])}}),
  append:async(request:any)=>{appends++;if(appendMode!=='unknown')for(const [address]of request.requestBody.values)remote.add(address);if(appendMode!=='ok')throw new Error('fixture lost response');return{data:{}};},
}}})}});
const {deliverMmsCalendarEmailOutput}=fixtureRequire('../lib/calendar/mmsCalendarEmailOutput');
const spreadsheet='fixtureSpreadsheetId1234567890';
const reset=()=>{states.clear();remote.clear();appends=0;appendMode='ok';};
test('sheet output appends a registered email once and verifies delivery',async()=>{
  reset();states.set('learner@example.test','pending');await deliverMmsCalendarEmailOutput('fixture',spreadsheet);assert.equal(states.get('learner@example.test'),'delivered');
  await deliverMmsCalendarEmailOutput('fixture',spreadsheet);assert.equal(appends,1);
});
test('address already present in the legacy sheet is not appended again',async()=>{
  reset();states.set('learner@example.test','pending');remote.add('learner@example.test');await deliverMmsCalendarEmailOutput('fixture',spreadsheet);assert.equal(appends,0);assert.equal(states.get('learner@example.test'),'delivered');
});
test('lost committed append is recovered by readback, without resend',async()=>{
  reset();states.set('learner@example.test','pending');appendMode='lost-committed';await deliverMmsCalendarEmailOutput('fixture',spreadsheet);
  assert.equal(states.get('learner@example.test'),'delivered');await deliverMmsCalendarEmailOutput('fixture',spreadsheet);assert.equal(appends,1);
});
test('unknown absent append is held, then reconciled if a delayed write appears',async()=>{
  reset();states.set('learner@example.test','pending');appendMode='unknown';await deliverMmsCalendarEmailOutput('fixture',spreadsheet);assert.equal(states.get('learner@example.test'),'uncertain');
  await deliverMmsCalendarEmailOutput('fixture',spreadsheet);assert.equal(appends,1);assert.equal(states.get('learner@example.test'),'uncertain');
  remote.add('learner@example.test');await deliverMmsCalendarEmailOutput('fixture',spreadsheet);assert.equal(states.get('learner@example.test'),'delivered');assert.equal(appends,1);
});
test('sheet output is optional and rejects invalid target IDs',async()=>{
  reset();assert.equal((await deliverMmsCalendarEmailOutput('fixture')).status,'not_configured');await assert.rejects(deliverMmsCalendarEmailOutput('fixture','bad id'),/invalid_mms_calendar_sheet/);assert.equal(appends,0);
});
