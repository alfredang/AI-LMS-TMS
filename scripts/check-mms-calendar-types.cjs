const ts=require('typescript'),fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const root=process.cwd(),config=ts.readConfigFile('tsconfig.json',ts.sys.readFile);
const parsed=ts.parseJsonConfigFileContent(config.config,ts.sys,root);
const modified=cp.execFileSync('git',['diff','--name-only','--diff-filter=M'],{encoding:'utf8'}).trim().split(/\r?\n/).filter(f=>/\.tsx?$/.test(f));
const added=cp.execFileSync('git',['ls-files','--others','--exclude-standard'],{encoding:'utf8'}).trim().split(/\r?\n/).filter(f=>/\.tsx?$/.test(f));
const feature=new Set(added.map(f=>path.resolve(root,f)));
function collect(baseline){
 const options={...parsed.options,incremental:false},host=ts.createCompilerHost(options),read=host.readFile;
 const original=new Map(baseline?modified.map(f=>[path.resolve(root,f),cp.execFileSync('git',['show','HEAD:'+f],{encoding:'utf8'})]):[]);
 host.readFile=f=>baseline&&feature.has(path.resolve(f))?undefined:original.get(path.resolve(f))??read(f);
 host.fileExists=f=>!(baseline&&feature.has(path.resolve(f)))&&ts.sys.fileExists(f);
 const program=ts.createProgram(parsed.fileNames.filter(f=>!baseline||!feature.has(path.resolve(f))),options,host);
 return ts.getPreEmitDiagnostics(program).map(d=>({file:d.file?path.relative(root,d.file.fileName):'',code:d.code,message:ts.flattenDiagnosticMessageText(d.messageText,' ')}));
}
const now=collect(false);if(global.gc)global.gc();const before=collect(true);
const keys=new Set(before.map(d=>JSON.stringify(d))),fresh=now.filter(d=>!keys.has(JSON.stringify(d)));
const report={baselineDiagnostics:before.length,currentDiagnostics:now.length,newDiagnostics:fresh};
fs.mkdirSync('scratch',{recursive:true});fs.writeFileSync('scratch/mms-calendar-type-results.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));process.exitCode=fresh.length?1:0;
