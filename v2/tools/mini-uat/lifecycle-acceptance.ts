/** Opt-in synthetic local lifecycle acceptance. Preserves the dedicated UAT volume and credentials. */
import assert from 'node:assert/strict';
import { spawn,type ChildProcess } from 'node:child_process';
import { createHash,randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname,resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createDatabase } from '@hms/db';
import { miniUatCredentials,assertPortsAvailable } from './local.js';
import { createMiniUatServer } from './server.js';
import { inspectOwnedDocker } from './docker.js';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
async function boot(){
 const child=spawn(process.execPath,['--import','tsx',fileURLToPath(new URL('./start.ts',import.meta.url)),'up'],{cwd:root,env:process.env,stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',(chunk:Buffer)=>{output+=chunk.toString();});child.stderr.on('data',(chunk:Buffer)=>{output+=chunk.toString();});
 try{for(let i=0;i<300;i++){if(child.exitCode!==null)throw new Error('UAT_START_FAILED');if(output.includes('按 Ctrl-C'))return child;await delay(200);}throw new Error('UAT_START_TIMED_OUT');}catch(error){await stop(child);throw error;}
}
async function stop(child:ChildProcess){if(child.exitCode!==null||child.signalCode!==null)return;child.kill('SIGTERM');const timeout=delay(15000).then(()=>{if(child.exitCode===null&&child.signalCode===null)throw new Error('UAT_STOP_TIMED_OUT');});await Promise.race([new Promise<void>((resolve,reject)=>child.once('exit',code=>code===0?resolve():reject(new Error('UAT_STOP_FAILED')))),timeout]);}
async function snapshot(){
 const credentials=await miniUatCredentials(root,false),connectionString=`postgresql://hms_mini_uat:${credentials.databasePassword}@127.0.0.1:55435/hms_uat_mini_local`,handle=createDatabase(connectionString);
 try{const rows=await handle.pool.query<{staff:string;rooms:string;beds:string;imports:string}>("SELECT (SELECT count(*) FROM staff) AS staff,(SELECT count(*) FROM room WHERE kind='GUEST') AS rooms,(SELECT count(*) FROM bed WHERE active) AS beds,(SELECT count(*) FROM audit_event WHERE action='SYNTHETIC_UAT_IMPORT') AS imports");return{counts:rows.rows[0]!,credentials,connectionString};}finally{await handle.destroy();}
}
await assertPortsAvailable('127.0.0.1',[4325,5175]);
let child:ChildProcess|undefined;
try{
 child=await boot();const before=await snapshot();assert.equal(before.counts.imports,'1');assert.equal((await fetch('http://127.0.0.1:5175')).status,200);assert.equal((await fetch('http://127.0.0.1:4325/api/health/ready')).status,200);
 await assert.rejects(createMiniUatServer({connectionString:before.connectionString,databasePurpose:'UAT',markerToken:'synthetic-wrong-marker-00000000000',mode:'synthetic-mini-uat',host:'127.0.0.1',port:4325,uatKey:before.credentials.uatKey,developmentKey:before.credentials.developmentKey,wechatHmacKey:before.credentials.wechatHmacKey}));
 const duplicate=spawn(process.execPath,['--import','tsx',fileURLToPath(new URL('./start.ts',import.meta.url)),'up'],{cwd:root,env:process.env,stdio:'ignore'});assert.equal(await new Promise<number|null>(resolve=>duplicate.once('exit',resolve)),1);assert.equal((await fetch('http://127.0.0.1:5175')).status,200);
 const issued=await fetch('http://127.0.0.1:4325/api/mini-uat/code',{method:'POST',headers:{'content-type':'application/json','x-hms-mini-uat-key':before.credentials.uatKey},body:JSON.stringify({installationId:randomUUID()})});assert.equal(issued.status,200);const code:unknown=await issued.json();const login=await fetch('http://127.0.0.1:4325/api/mini/auth/login',{method:'POST',headers:{'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify(code)});assert.equal(login.status,201);
 await stop(child);child=undefined;await assertPortsAvailable('127.0.0.1',[4325,5175,55435]);assert.equal(inspectOwnedDocker().running,false);
 child=await boot();const after=await snapshot();assert.deepEqual(after.counts,before.counts);assert.equal(createHash('sha256').update(JSON.stringify(after.credentials)).digest('hex'),createHash('sha256').update(JSON.stringify(before.credentials)).digest('hex'));assert.equal((await fetch('http://127.0.0.1:5175/api/health/ready')).status,200);
 console.log(JSON.stringify({result:'PASSED',scenario:'independent-local-start-restart-stop',counts:after.counts,duplicateStartRejected:true,wrongMarkerRejected:true,codeToLogin:true,keysPreserved:true}));
}finally{if(child)await stop(child);}
