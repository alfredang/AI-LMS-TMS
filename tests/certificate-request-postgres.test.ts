import { Pool } from 'pg';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';

// Opt-in fixture database on localhost. No production pool, real Drive files or Gmail transport.
const port = process.env.CERT_REQUEST_TEST_PORT;
test('storefront service resolves a single learner, repairs PDFs and sends one message', { skip: !port }, async () => {
  const pool = new Pool({host:'127.0.0.1',port:Number(port),user:'cert_fixture',database:'postgres',max:1});
  const stub=(path:string,exports:object)=>{const id=require.resolve(path);require.cache[id]={id,filename:id,loaded:true,exports} as any};
  stub('../lib/db',pool);
  stub('../lib/learner/enrolmentDetailRequest',{ensureEnrolmentDetailRequestTable:async()=>{}});
  const messages:any[]=[], created:any[]=[];
  stub('../lib/gmailOauthSend',{sendViaGmailOAuth:async (msg:any)=>{messages.push(msg);return {ok:true}}});
  const drive={files:{
    get:async ({fileId}:any)=>{
      if(fileId==='deleted')throw {code:404};
      if(fileId==='quota')throw {code:403};
      return {data:{id:fileId,trashed:fileId==='trash',mimeType:'application/pdf',permissions:[{type:'anyone'}]}};
    },
    list:async ({q}:any)=>({data:{files:q.includes("appProperties")?(q.includes("000000000004")?[{id:"recovered"}]:[]):[{id:'folder'}]}}),
    copy:async()=>({data:{id:'copy'}}),export:async()=>({data:Buffer.from('fake')}),delete:async()=>{},
    create:async (args:any)=>{created.push(args.requestBody);return {data:{id:'new'+created.length,webViewLink:'https://drive.google.com/file/d/new'+created.length+'/view'}}}
  },permissions:{create:async()=>{}}};
  stub('../lib/google-auth/googleAuth',{getGoogleDriveClient:async()=>drive,getGoogleSlidesClient:async()=>({presentations:{batchUpdate:async()=>{}}})});
  process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT='service-test';
  const handler=require('../pages/api/external/certificates/request').default;
  const rules=require('../lib/services/certificateRequestRules');
  const id=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
  const post=async (identity:string,courseCode='',key='service-test',extra:object={},expected?:string)=>{
    let status=0, out:any;
    const res={setHeader(){},status(s:number){status=s;return this},end(){},json(x:any){out=x}};
    await handler({method:'POST',headers:{'x-api-key':key},body:{identity,courseCode,source:'a'.repeat(64),to:'other@sample.test',manual_override:true,
      funded:true,nonFunded:true,mmsStatus:'none',...extra}},res);
    if(status===202)assert.deepEqual(out,expected ? {accepted:true,mmsDelivery:expected} : {accepted:true});
    return status;
  };
  try {
    await pool.query(`CREATE TEMP TABLE certificate_request_limit (bucket text PRIMARY KEY, expires_at timestamptz, hits integer);
      CREATE TEMP TABLE app_user (id uuid,email text,secondary_email text,additional_emails text[],full_name text,account_status text);
      CREATE TEMP TABLE learner_profile(user_id uuid,nric text);
      CREATE TEMP TABLE course(id int,course_code text,new_course_code text,title text);
      CREATE TEMP TABLE course_run(id int,course_run_id text,class_status text,is_deleted bool,start_date date,end_date date);
      CREATE TEMP TABLE enrollment(id uuid,user_id uuid,email text,course_id int,course_run_id int,certificate text,enrolment_id text,course_reference text,nric text,assessment_status text,enrolment_status text,updated_at timestamptz);
      CREATE TEMP TABLE enrolment_detail_request(enrollment_uuid uuid,user_id uuid,course_run_uuid int,trainee_name text,nric text,email text,status text,submitted_at timestamptz);
      CREATE TEMP TABLE ssg_enrolment_record(enrolment_reference text,course_run_id text,learner_name text,learner_email text,learner_nric text,updated_at timestamptz);
      CREATE TEMP TABLE ssg_enrolments(enrolment_id text,course_run_id text,trainee_name text,trainee_nric text,personal_data_masked boolean,imported_at timestamptz);
      CREATE TEMP TABLE training_provider (created_at date, certificate_attendance_threshold integer,admin_settings jsonb,google_slides_template_id text,certificate_folder_url text,certificate_template_url text);
      CREATE TEMP TABLE course_session (course_run_id int,id int,deleted bool);
      CREATE TEMP TABLE course_attendance(session_id int,nric text,user_id uuid,is_present bool);
      INSERT INTO training_provider VALUES(now(),60,null,'slide','root','');
      INSERT INTO app_user VALUES('${id(91)}','owner@example.test','alias@example.test','{}','Same Name','active'),('${id(92)}','other@example.test',null,'{}','Same Name','active');
      INSERT INTO ssg_enrolment_record VALUES('enr1','1','Full Name','ssg@example.test','S1234567A',now());
      INSERT INTO course SELECT i,'TGS-'||i,'NEW-'||i,'Course '||i FROM generate_series(1,21) i;
      INSERT INTO course_run SELECT i,i::text,CASE WHEN i=8 THEN 'Cancelled' ELSE 'Confirmed' END,i=9,current_date-1,current_date-1 FROM generate_series(1,21) i;
      INSERT INTO course_session SELECT i,i,false FROM generate_series(1,21) i WHERE i<>10;
      INSERT INTO course_attendance SELECT i,'S1234567A','${id(91)}',true FROM generate_series(1,21) i WHERE i<>10;
      INSERT INTO enrollment SELECT ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'${id(91)}','signup@example.test',i,i,
        CASE WHEN i IN (3,4,10) THEN null ELSE 'https://drive.google.com/file/d/'||(CASE WHEN i=2 THEN 'deleted' WHEN i=5 THEN 'trash' WHEN i=11 THEN 'quota' ELSE 'old'||i END)||'/view' END,
        'enr'||i,null,'S1234567A', CASE WHEN i=6 THEN 'Not Yet Competent' WHEN i=2 THEN 'Passed' ELSE 'Competent' END, CASE WHEN i=7 THEN 'Withdrawn' ELSE 'Confirmed' END,now() FROM generate_series(1,21) i;`);
    assert.equal(await post('Full Name','','wrong'),401);
    assert.equal(await post('Same Name','TGS-1'),202);
    assert.equal(await post('unknown'),202);
    assert.equal(messages.length,0);
    for(const identity of ['FULL NAME','ssg@example.test','owner@example.test','alias@example.test','signup@example.test'])assert.equal(await rules.matchLearner(pool,identity),id(91));
    assert.equal(await post('Full Name'),202);
    assert.equal(messages.length,1);
    assert.equal(messages[0].to,'owner@example.test');
    assert.ok(!messages[0].cc && !messages[0].bcc && !messages[0].attachments);
    assert.match(messages[0].text,/Hello FULL NAME,/);
    assert.equal(created.length,3);
    assert.ok(created.every(c=>c.name.includes(c.appProperties.enrollmentId)));
    assert.equal(messages[0].text.match(/drive.google.com/g).length,15);
    assert.match(messages[0].text,/recovered/);
    assert.doesNotMatch(messages[0].text,/deleted|trash|quota|old[6789]\//);
    const edit = require('../pages/api/training-provider/certificate-email-template').default;
    const save = async (requestBody: string) => {
      const response = { code: 0, setHeader() {}, status(s: number) { this.code=s; return this; }, json() {} };
      await edit({ method:'PUT', headers:{'x-api-key':'service-test'},
        body:{template:'certificate_request', requestSubject:'Your certificates', requestBody} }, response);
      return response.code;
    };
    assert.equal(await save('No links here'), 400);
    assert.equal(await save('Hello {LEARNER_NAME}\n{CERTIFICATE_LINKS}'), 200);
    await post('alias@example.test','new-2');
    assert.equal(messages[1].subject, 'Your certificates');
    assert.equal(messages.length,2);
    assert.equal(messages[1].text.match(/drive.google.com/g).length,1);
    await post('owner@example.test','TGS-2');
    assert.equal(messages.length,2);
    assert.equal(created.length,3);
    for (let i=0;i<5;i++) assert.equal(await post('unknown'),202);
    assert.equal(await post('unknown'),429);
    const reset = async () => {
      await pool.query('DELETE FROM certificate_request_limit');
      messages.length=0;
    };
    await reset();
    await pool.query("UPDATE course SET course_code='C104',new_course_code=null WHERE id=12");
    await pool.query("UPDATE enrollment SET course_reference='C-111', certificate=null WHERE course_id=13");
    const email='owner@example.test';
    const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
    const mms={funded:false,mmsStatus:'links',mmsRecipient:digest(email)};
    // An old storefront may still request an MMS delivery decision. No TMS lookup or issuance.
    await post(email,'',undefined,mms,'links');
    await post(email,'',undefined,mms);
    assert.equal(messages.length,0);
    await post(email,'',undefined,{nonFunded:false});
    assert.doesNotMatch(messages[0].text,/old12\//);
    assert.equal(created.length,3);
    await post(email,'C999',undefined,mms,'links');
    assert.equal(messages.length,1,'MMS result suppresses TMS no-record email');
    await reset();
    await post(email,'',undefined,{...mms,funded:true},'links');
    assert.equal(messages.length,1);
    assert.doesNotMatch(messages[0].text,/old12\//);
    assert.equal(created.length,3);
    await reset();
    await post(email,'TGS-6',undefined,{nonFunded:false});
    assert.equal(messages[0].to,email);
    assert.match(messages[0].text,/No competent record found yet\./);
    await post(email,'C999',undefined,{...mms,mmsStatus:'empty'},'no_record');
    assert.equal(messages.length,1);
    await post(email,'C998',undefined,{mmsStatus:'unavailable'});
    await post(email,'TGS-11'); // Drive failure with a valid Competent record
    assert.equal(messages.length,1);
    await reset();
    await post('local@example.test','C104',undefined,{...mms,mmsRecipient:digest('local@example.test')},'links');
    await post('local@example.test','C999',undefined,{...mms,mmsRecipient:digest('local@example.test'),mmsStatus:'empty'},'no_record');
    await post('Full Name','',undefined,{...mms,funded:true,mmsRecipient:digest('different@example.test')});
    await post('Same Name','',undefined,{...mms,funded:true});
    await post(email,'',undefined,{mmsStatus:'ambiguous'});
    assert.equal(messages.length,0);
  } finally { await pool.end(); }
});
