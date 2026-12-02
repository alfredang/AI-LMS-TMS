const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
if(fs.existsSync('.env.local')||fs.existsSync('.env'))throw Error('Build only from an isolated checkout without runtime environment files.');
const out='scratch/mms-calendar-verification';fs.mkdirSync(out,{recursive:true});
const build=cp.spawnSync(process.execPath,[require.resolve('next/dist/bin/next'),'build','--webpack'],{encoding:'utf8',maxBuffer:30*1024*1024,
 env:{...process.env,ENABLE_APP_SCHEDULER:'false',ENABLE_CALENDAR_WRITES:'false',MMS_REGISTRATION_CALENDAR_ENABLED:'false',
 DATABASE_URL:'postgresql://fixture:fixture@127.0.0.1:9/non_operational',NEXT_TELEMETRY_DISABLED:'1',NODE_OPTIONS:'--max-old-space-size=6144'}});
fs.writeFileSync(path.join(out,'build.log'),(build.stdout||'')+(build.stderr||''));
const tracePath='.next/server/pages/api/external/mms-registration-calendar.js.nft.json';
const files=fs.existsSync(tracePath)?JSON.parse(fs.readFileSync(tracePath,'utf8')).files:[];
const hasPrivateConfig=files.some(file=>/config[/\\].*\.private\.json$/.test(file));
const hasMigration=files.some(file=>file.replace(/\\/g,'/').endsWith('/database/migrations/create_mms_calendar_intake.sql'));
const report={observedAt:new Date().toISOString(),exitCode:build.status,error:build.error?.message,tracedFiles:files.length,hasPrivateConfig,hasMigration};
fs.writeFileSync(path.join(out,'build-results.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));process.exitCode=build.status!==0||hasPrivateConfig||!hasMigration?1:0;
