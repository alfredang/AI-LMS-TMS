const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),vm=require('node:vm');
const root=process.cwd(),output=path.join(root,'scratch/mms-calendar-verification');fs.mkdirSync(output,{recursive:true});
const results=[];
function run(name,args,env={}){
 const result=cp.spawnSync(process.execPath,args,{cwd:root,env:{...process.env,ENABLE_APP_SCHEDULER:'false',ENABLE_CALENDAR_WRITES:'false',...env},encoding:'utf8',maxBuffer:20*1024*1024});
 fs.writeFileSync(path.join(output,name+'.log'),(result.stdout||'')+(result.stderr||''));results.push({name,exitCode:result.status,error:result.error?.message});
}
run('focused-tests',['--import','tsx','--test','tests/calendar-ssg-runtime.test.ts','tests/mms-registration-calendar.test.ts','tests/mms-calendar-email-output.test.ts','tests/calendar-course-info.test.ts',
 'tests/calendar-course-info-runtime.test.ts','tests/calendar-event-meet.test.ts','tests/calendar-class-meet.test.ts','tests/trainer-calendar-meet-runtime.test.ts']);
if(process.env.MMS_CALENDAR_DB_TEST==='1')run('database-http-integration',['--import','tsx','--test','tests/mms-registration-calendar-runtime.test.ts']);
run('api-auth',['scripts/check-api-auth.js']);
// Existing Windows-only baseline key mismatch: verify the unchanged guard with
// portable relative keys in memory; never rewrite the repository baseline.
let portableCode=0;const guard=path.join(root,'scripts/check-design-tokens.js');const portable={...path,relative:(a,b)=>path.relative(a,b).replace(/\\/g,'/')};
try{vm.runInNewContext(fs.readFileSync(guard,'utf8'),{__dirname:path.dirname(guard),require:name=>name==='path'?portable:require(name),
 process:{argv:[process.execPath,guard],exit:code=>{portableCode=code;throw new Error('guard_exit');}},console:{log:()=>{},error:()=>{portableCode=1;}}});}catch(error){if(error.message!=='guard_exit')throw error;}
results.push({name:'design-tokens-portable-keys',exitCode:portableCode});
run('types',['--expose-gc','--max-old-space-size=6144','scripts/check-mms-calendar-types.cjs']);
const report={observedAt:new Date().toISOString(),baseline:cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),results};
fs.writeFileSync(path.join(output,'results.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));process.exitCode=results.some(r=>r.exitCode!==0)?1:0;
