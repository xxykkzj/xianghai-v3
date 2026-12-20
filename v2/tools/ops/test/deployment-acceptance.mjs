import assert from 'node:assert/strict';
import { spawn,execFileSync } from 'node:child_process';
import { createHash,randomBytes,randomUUID } from 'node:crypto';
import { appendFile,mkdtemp,mkdir,writeFile,readFile,rm } from 'node:fs/promises';
import { resolve,join } from 'node:path';
import https from 'node:https';
import { tmpdir } from 'node:os';
const root=process.cwd(),tag=randomBytes(8).toString('hex'),project='hms-ops-'+tag;
const dir=await mkdtemp(join(tmpdir(),'hms-m10-deploy-')),backupDir=join(dir,'backups');await mkdir(backupDir,{mode:0o700});
const base=resolve('tools/ops/deploy/compose.yml'),override=join(dir,'isolated-db.yml'),config=join(dir,'deployment.env'),runtime=join(dir,'runtime.env');
const images={api:'local/hms-ops-api:'+tag,edge:'local/hms-ops-edge:'+tag,broken:'local/hms-ops-broken:'+tag};
const password=randomBytes(24).toString('hex'),marker=randomBytes(32).toString('hex'),token=randomBytes(32).toString('hex'),csrf=randomBytes(32).toString('hex');
const childEnv={...process.env,COMPOSE_PROJECT_NAME:project},builtImages=[];let step='prepare',checks=0;
async function fingerprint(){const files=execFileSync('git',['ls-files','-z','--cached','--others','--exclude-standard','apps','packages','tools','package.json','pnpm-lock.yaml','tsconfig.json','.dockerignore'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean).sort();const hash=createHash('sha256');for(const file of files)hash.update(file+'\0').update(await readFile(file));return{sha:hash.digest('hex'),files:files.length};}
const sourceBefore=await fingerprint();
await mkdir(resolve('.runtime/m10-ops'),{recursive:true,mode:0o700});
async function run(binary,args,{input,allowFailure=false}={}){
 process.stdout.write(JSON.stringify({event:'started',step,at:new Date().toISOString()})+'\n');
 return await new Promise((resolvePromise,reject)=>{let stdout='',stderr='';const child=spawn(binary,args,{cwd:root,env:childEnv,stdio:['pipe','pipe','pipe']});const timer=setTimeout(()=>child.kill('SIGTERM'),step.startsWith('build-')?600000:300000);child.stdout.on('data',chunk=>{stdout+=chunk.toString();});child.stderr.on('data',chunk=>{stderr+=chunk.toString();});child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('exit',code=>{clearTimeout(timer);void appendFile(resolve('.runtime/m10-ops/deployment-process.log'),JSON.stringify({step,code,stdout,stderr})+'\n',{mode:0o600}).then(()=>{if(code===0||allowFailure)resolvePromise({code,stdout,stderr});else reject(new Error('SYNTHETIC_DEPLOY_STEP_FAILED:'+step));},reject);});child.stdin.end(input);});
}
const compose=(args,options)=>run('docker',['compose','--env-file',config,'-f',base,'-f',override,...args],options);
// Failure diagnostics stay private and bounded; they cannot replace the original
// acceptance error or delay cleanup beyond the short diagnostic command budget.
async function diagnosticCommand(args){
 return await new Promise(resolveResult=>{
  let stdout='',stderr='',size=0,truncated=false,settled=false;
  const child=spawn('docker',args,{cwd:root,env:childEnv,stdio:['ignore','pipe','pipe']});
  const timer=setTimeout(()=>{truncated=true;child.kill('SIGKILL');},5000);
  const finish=code=>{if(settled)return;settled=true;clearTimeout(timer);resolveResult({code,stdout,stderr,truncated});};
  const collect=(chunk,isError)=>{const available=Math.max(0,65536-size),part=chunk.subarray(0,available).toString();size+=Math.min(chunk.length,available);if(isError)stderr+=part;else stdout+=part;if(chunk.length>available){truncated=true;child.kill('SIGKILL');}};
  child.stdout.on('data',chunk=>collect(chunk,false));child.stderr.on('data',chunk=>collect(chunk,true));
  child.once('error',()=>finish(null));child.once('close',finish);
 });
}
async function diagnoseDatabaseStart(){
 try{
  const located=await diagnosticCommand(['compose','--env-file',config,'-f',base,'-f',override,'ps','--all','--quiet','db']);
  const container=located.stdout.trim();if(located.code!==0||!/^([a-f0-9]{12}|[a-f0-9]{64})$/u.test(container))throw new Error('DIAGNOSTIC_CONTAINER_UNAVAILABLE');
  const inspected=await diagnosticCommand(['inspect','--format','{{json .State}}',container]);
  const logs=await diagnosticCommand(['logs','--tail','80',container]);
  const state=inspected.code===0?JSON.parse(inspected.stdout):null;
  const text=logs.stdout+'\n'+logs.stderr;
  const classification=state?.OOMKilled===true?'OOM':/no space left on device/iu.test(text)?'NO_SPACE':/initdb: error:/iu.test(text)?'INITDB_ERROR':'UNCLASSIFIED';
  await writeFile(resolve('.runtime/m10-ops',`deployment-database-${tag}.json`),JSON.stringify({at:new Date().toISOString(),inspected,logs})+'\n',{mode:0o600,flag:'wx'});
  process.stdout.write(JSON.stringify({event:'database-start-diagnostic',classification,exitCode:Number.isInteger(state?.ExitCode)?state.ExitCode:null,oomKilled:typeof state?.OOMKilled==='boolean'?state.OOMKilled:null,truncated:inspected.truncated||logs.truncated})+'\n');
 }catch{process.stdout.write(JSON.stringify({event:'database-start-diagnostic',classification:'DIAGNOSTIC_UNAVAILABLE'})+'\n');}
}
async function request(port,path,options={}){assert.match(String(port),/^\d+$/u);return new Promise((resolvePromise,reject)=>{const req=https.request({hostname:'127.0.0.1',port,path,rejectUnauthorized:false,...options,servername:'localhost',headers:{...options.headers,host:'localhost'}},res=>{let body='';res.on('data',chunk=>{body+=chunk.toString();});res.once('end',()=>resolvePromise({status:res.statusCode,body}));});req.once('error',reject);req.end(options.body);});}
const sha=value=>createHash('sha256').update(value).digest('hex');
async function writeConfig(image){await writeFile(config,`V2_RELEASE_IMAGE=${image}\nV2_EDGE_IMAGE=${images.edge}\nV2_RUNTIME_ENV_FILE=${runtime}\nV2_BACKUP_HOST_DIRECTORY=${backupDir}\nV2_PUBLIC_ADDRESS=localhost\nV2_HTTPS_PORT=0\n`,{mode:0o600});}
try{
 await writeFile(runtime,`NODE_ENV=production\nDATABASE_URL=postgresql://synthetic:${password}@db:5432/hms_prod_synthetic\nV2_DATABASE_PURPOSE=production\nV2_ENVIRONMENT_MARKER=${marker}\nV2_ORIGIN=https://localhost\nV2_PERSONAL_KEY_VERSION=synthetic-v1\nV2_IDENTITY_ENCRYPTION_KEY=${Buffer.alloc(32,71).toString('hex')}\nV2_IDENTITY_HMAC_KEY=${Buffer.alloc(32,72).toString('hex')}\nV2_DRAFT_ENCRYPTION_KEY=${Buffer.alloc(32,73).toString('hex')}\nV2_BACKUP_KEY_VERSION=synthetic-backup-v1\nV2_BACKUP_KEY=${Buffer.alloc(32,91).toString('hex')}\nV2_BACKUP_DIRECTORY=/backups\nV2_OPS_CONFIRMATION_KEY=${Buffer.alloc(32,95).toString('hex')}\nV2_OPS_ACTOR_ID=00000000-0000-4000-8000-000000000001\nV2_DINGTALK_MODE=disabled\nV2_WECHAT_MODE=disabled\n`,{mode:0o600});
 await writeConfig(images.api);
 await writeFile(override,`services:\n  db:\n    image: postgres:17.5-bookworm\n    environment:\n      POSTGRES_USER: synthetic\n      POSTGRES_PASSWORD: ${password}\n      POSTGRES_DB: hms_prod_synthetic\n    healthcheck:\n      test: [CMD-SHELL, pg_isready -U synthetic -d hms_prod_synthetic]\n      interval: 1s\n      timeout: 3s\n      retries: 30\n`,{mode:0o600});
 step='build-runtime';await run('docker',['build','--target','runtime','-t',images.api,'-f','tools/ops/deploy/Dockerfile','.']);builtImages.push(images.api);
 step='build-edge';await run('docker',['build','--target','edge','-t',images.edge,'-f','tools/ops/deploy/Dockerfile','.']);builtImages.push(images.edge);
 step='compose-validation';await compose(['config','--quiet']);checks++;
 step='database';await compose(['up','-d','--wait','db']);
 step='backup-directory';await compose(['run','--rm','--user','root','maintenance','sh','-c','chown postgres:postgres /backups && chmod 700 /backups']);
 step='explicit-production-initialization';await compose(['run','--rm','maintenance','node','apps/api/dist/ops.js','init-production']);checks++;
 step='seed-synthetic-staff';await compose(['exec','-T','db','psql','-v','ON_ERROR_STOP=1','-U','synthetic','-d','hms_prod_synthetic'],{input:`INSERT INTO staff(id,name) VALUES('00000000-0000-4000-8000-000000000001','合成部署管理员'); INSERT INTO staff_role(staff_id,role) VALUES('00000000-0000-4000-8000-000000000001','ADMIN'); INSERT INTO session(id,token_hash,staff_id,csrf_hash,expires_at) VALUES('${randomUUID()}','${sha(token)}','00000000-0000-4000-8000-000000000001','${sha(csrf)}',now()+interval '1 hour');`});
 step='initial-release';await compose(['up','-d','--wait','--wait-timeout','90','api','worker','edge']);
 let port=(await compose(['port','edge','443'])).stdout.trim().split(':').at(-1);
 step='tls-and-routes';assert.equal((await request(port,'/api/health/ready')).status,200);assert.equal((await request(port,'/api/dev/identities')).status,404);assert.equal((await request(port,'/api/session')).status,401);assert.equal((await request(port,'/operations')).status,200);checks+=4;
 step='synthetic-write';const response=await request(port,'/api/people',{method:'POST',headers:{origin:'https://localhost',cookie:`hms_session=${token}; hms_csrf=${csrf}`,'x-csrf-token':csrf,'idempotency-key':randomUUID(),'content-type':'application/json'},body:JSON.stringify({name:'合成部署保留客人',gender:'MALE',phone:null,preferences:[],remarks:'合成切换后新增',document:{type:'PASSPORT',number:'SYNTHETICDEPLOY'}})});assert.equal(response.status,201);checks++;
 const personId=JSON.parse(response.body).personId;
 step='compiled-backup';const directBackup=await compose(['exec','-T','api','node','apps/api/dist/ops.js','backup-now']);assert.match(JSON.parse(directBackup.stdout.trim()).archiveSha,/^[a-f0-9]{64}$/u);checks++;
 step='valid-release';const record=join(dir,'release.json');await run(process.execPath,['tools/ops/deploy/release.mjs','deploy',config,record,'CONFIRM_LOCAL_RELEASE']);const recorded=JSON.parse(await readFile(record,'utf8'));assert.match(recorded.backup.archiveSha,/^[a-f0-9]{64}$/u);checks++;
 step='compiled-empty-copy-restore';await compose(['exec','-T','db','psql','-v','ON_ERROR_STOP=1','-U','synthetic','-d','hms_prod_synthetic'],{input:'CREATE DATABASE hms_uat_restore_synthetic;'});
 const restoreRuntime=join(dir,'restore.env'),restoreConfig=join(dir,'restore-deployment.env'),restoreMarker=randomBytes(32).toString('hex');
 await writeFile(restoreRuntime,(await readFile(runtime,'utf8')).replace('/hms_prod_synthetic','/hms_uat_restore_synthetic').replace('V2_DATABASE_PURPOSE=production','V2_DATABASE_PURPOSE=uat').replace(`V2_ENVIRONMENT_MARKER=${marker}`,`V2_ENVIRONMENT_MARKER=${restoreMarker}`)+`V2_RESTORE_SOURCE_MARKER=${marker}\n`,{mode:0o600});
 await writeFile(restoreConfig,(await readFile(config,'utf8')).replace(runtime,restoreRuntime),{mode:0o600});
 const restoreArgs=['compose','--env-file',restoreConfig,'-f',base,'run','--rm','maintenance'];
 const restored=await run('docker',[...restoreArgs,'node','apps/api/dist/ops.js','restore',recorded.backup.id,recorded.backup.archiveSha]);assert.equal(JSON.parse(restored.stdout.trim()).recoveryRequired,true);checks++;
 const restoredHealth=await run('docker',[...restoreArgs,'node','apps/api/dist/ops.js','health']);assert.equal(JSON.parse(restoredHealth.stdout.trim()).recoveryRequired,true);checks++;
 const rejected=await run('docker',[...restoreArgs,'node','apps/api/dist/production.js'],{allowFailure:true});assert.notEqual(rejected.code,0);checks++;
 step='broken-artifact';const brokenFile=join(dir,'Broken.Dockerfile');await writeFile(brokenFile,`FROM ${images.api}\nUSER root\nRUN rm /app/apps/api/dist/production.js\nUSER postgres\n`);await run('docker',['build','-t',images.broken,'-f',brokenFile,dir]);builtImages.push(images.broken);await writeConfig(images.broken);
 step='failed-release';const failed=await run(process.execPath,['tools/ops/deploy/release.mjs','deploy',config,join(dir,'failed.json'),'CONFIRM_LOCAL_RELEASE'],{allowFailure:true});assert.notEqual(failed.code,0);checks++;
 step='rollback';await writeConfig(images.api);await run(process.execPath,['tools/ops/deploy/release.mjs','rollback',config,join(dir,'rollback.json'),'CONFIRM_PREVIOUS_RELEASE']);port=(await compose(['port','edge','443'])).stdout.trim().split(':').at(-1);assert.equal((await request(port,'/api/health/ready')).status,200);checks++;
 step='data-after-rollback';const person=await request(port,'/api/people/'+personId,{headers:{cookie:`hms_session=${token}; hms_csrf=${csrf}`}});assert.equal(person.status,200);assert.ok(person.body.includes('合成部署保留客人'));assert.ok(!person.body.includes('SYNTHETICDEPLOY'));checks++;
 step='safe-ops-health';const health=await compose(['run','--rm','maintenance','node','apps/api/dist/ops.js','health']);assert.equal(JSON.parse(health.stdout.trim()).automaticDeletionEnabled,false);checks++;
 const sourceAfter=await fingerprint();step='source-freeze';process.stdout.write(JSON.stringify({event:'source-comparison',before:sourceBefore,after:sourceAfter})+'\n');if(JSON.stringify(sourceAfter)!==JSON.stringify(sourceBefore))throw new Error('SYNTHETIC_SOURCE_CHANGED');
 process.stdout.write(JSON.stringify({code:'M10_SYNTHETIC_DEPLOYMENT_OK',checks,providerCalls:0,publicDeployment:false,sourceUnchanged:true,source:sourceAfter})+'\n');
}catch(error){process.stdout.write(JSON.stringify({code:'M10_SYNTHETIC_DEPLOYMENT_FAILED',step,reason:error instanceof Error&&error.message.startsWith('SYNTHETIC_')?error.message:'ASSERTION_OR_PROCESS_FAILURE',checks})+'\n');process.exitCode=1;if(step==='database')await diagnoseDatabaseStart();}
finally{
 step='cleanup';await compose(['down','--volumes','--remove-orphans'],{allowFailure:true});
 // This bind mount was created by this test only. Remove its contents inside
 // Docker as well: VM-local bind paths may not be shared with the host temp path.
 if(builtImages.includes(images.api))await run('docker',['run','--pull=never','--rm','--network','none','--user','root','-v',`${backupDir}:/backups`,images.api,'node','-e',`const fs=require('node:fs');for(const child of fs.readdirSync('/backups'))fs.rmSync('/backups/'+child,{recursive:true,force:true});fs.chownSync('/backups',${process.getuid?.()??501},${process.getgid?.()??20});`],{allowFailure:true});
 if(builtImages.length)await run('docker',['image','rm',...builtImages],{allowFailure:true});await rm(dir,{recursive:true,force:true});
}
