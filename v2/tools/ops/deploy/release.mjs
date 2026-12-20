#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { lstat,readFile,open } from 'node:fs/promises';
import { dirname,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const here=dirname(fileURLToPath(import.meta.url));
function run(args,failureCode){return new Promise((resolve,reject)=>{let output='';const child=spawn('docker',['compose',...args],{stdio:['ignore','pipe','ignore']});child.stdout.on('data',chunk=>{output+=chunk.toString();if(output.length>1048576)child.kill();});child.once('error',()=>reject(new Error(failureCode)));child.once('exit',code=>code===0?resolve(output):reject(new Error(failureCode)));});}
async function privateFile(path){const stat=await lstat(path);if(!stat.isFile()||stat.isSymbolicLink()||(stat.mode&0o077)!==0)throw new Error('DEPLOYMENT_PRIVATE_FILE_REQUIRED');}
let recordFile,record;
async function persist(){const body=Buffer.from(JSON.stringify(record)+'\n');await recordFile.write(body,0,body.length,0);await recordFile.truncate(body.length);await recordFile.sync();}
try{
 const [mode,configuration,stateFile,confirmation]=process.argv.slice(2);if(!['deploy','rollback'].includes(mode)||!configuration||!stateFile||confirmation!==(mode==='deploy'?'CONFIRM_LOCAL_RELEASE':'CONFIRM_PREVIOUS_RELEASE'))throw new Error('DEPLOYMENT_CONFIRMATION_REQUIRED');
 await privateFile(configuration);const source=await readFile(configuration,'utf8');
 const environment=Object.fromEntries(source.split('\n').filter(line=>line.trim()&&!line.startsWith('#')).map(line=>{const at=line.indexOf('=');if(at<1)throw new Error('DEPLOYMENT_CONFIG_INVALID');return[line.slice(0,at),line.slice(at+1)];}));
 for(const key of ['V2_RELEASE_IMAGE','V2_EDGE_IMAGE'])if(!/^[a-z0-9./_-]+(?::[a-f0-9]{12,64}|@sha256:[a-f0-9]{64})$/u.test(environment[key]??''))throw new Error('DEPLOYMENT_IMMUTABLE_IMAGE_REQUIRED');
 if(!environment['V2_RUNTIME_ENV_FILE']||!environment['V2_BACKUP_HOST_DIRECTORY'])throw new Error('DEPLOYMENT_CONFIG_INVALID');await privateFile(environment['V2_RUNTIME_ENV_FILE']);
 // Reserve the record before any external command. An existing record is never
 // overwritten, and failures update only the file this invocation created.
 try{recordFile=await open(stateFile,'wx',0o600);}catch(error){throw new Error(error.code==='EEXIST'?'DEPLOYMENT_RECORD_EXISTS':'DEPLOYMENT_RECORD_UNAVAILABLE');}
 record={version:1,mode,state:'PREPARING',phase:'PREFLIGHT',startedAt:new Date().toISOString(),completedAt:null,apiImage:environment['V2_RELEASE_IMAGE'],edgeImage:environment['V2_EDGE_IMAGE'],backup:null,manualBackEntryRequired:mode==='rollback'};await persist();
 const args=['--env-file',resolve(configuration),'-f',resolve(here,'compose.yml')];
 // Readiness runs the selected artifact's complete ledger guard, so an
 // incompatible downgrade fails closed. No automatic reverse migration occurs.
 if(mode==='deploy'){
  record.phase='BACKUP';await persist();
  const backup=JSON.parse(await run([...args,'exec','-T','api','node','apps/api/dist/ops.js','backup-now'],'DEPLOYMENT_BACKUP_FAILED'));
  if(typeof backup.id!=='string'||!/^[a-f0-9]{64}$/u.test(backup.archiveSha)||!/^[a-f0-9]{64}$/u.test(backup.manifestSha))throw new Error('DEPLOYMENT_BACKUP_REQUIRED');
  record.backup=backup;record.phase='MIGRATION';await persist();
  await run([...args,'run','--rm','maintenance','node','apps/api/dist/migrate-cli.js'],'DEPLOYMENT_MIGRATION_FAILED');
 }
 record.phase='READINESS';await persist();
 await run([...args,'up','-d','--wait','--wait-timeout','90','api','worker','edge'],'DEPLOYMENT_READINESS_FAILED');
 record.state='SUCCEEDED';record.phase='READY';record.completedAt=new Date().toISOString();await persist();
 process.stdout.write(JSON.stringify({code:'DEPLOYMENT_READY',...record})+'\n');
}catch(error){
 const code=error instanceof Error&&/^[A-Z_]+$/u.test(error.message)?error.message:'DEPLOYMENT_FAILED';
 if(recordFile&&record){record.state='FAILED';record.errorCode=code;record.completedAt=new Date().toISOString();await persist().catch(()=>undefined);}
 process.stdout.write(JSON.stringify({code})+'\n');process.exitCode=1;
}finally{await recordFile?.close().catch(()=>undefined);}
