import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp,writeFile,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { expect,it } from 'vitest';
const execute=promisify(execFile);
// The release script requires POSIX owner-only modes for its environment files.
it.skipIf(process.platform === 'win32')('OPS-02 existing deployment record refuses all external commands and remains unchanged',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'hms-release-record-'));
 try{
  const calls=join(dir,'calls'),runtime=join(dir,'runtime.env'),configuration=join(dir,'deployment.env'),record=join(dir,'record.json');
  await writeFile(runtime,'SYNTHETIC_ONLY=true\n',{mode:0o600});
  await writeFile(configuration,`V2_RELEASE_IMAGE=local/synthetic:aaaaaaaaaaaa\nV2_EDGE_IMAGE=local/synthetic:bbbbbbbbbbbb\nV2_RUNTIME_ENV_FILE=${runtime}\nV2_BACKUP_HOST_DIRECTORY=${dir}\n`,{mode:0o600});
  await writeFile(record,'SYNTHETIC PRIOR RECORD\n',{mode:0o600});
  await writeFile(join(dir,'docker'),`#!${process.execPath}\nconst fs=require('node:fs');fs.appendFileSync(process.env.SYNTHETIC_RELEASE_CALLS,'called\\n');if(process.argv.includes('backup-now'))process.stdout.write(JSON.stringify({id:'00000000-0000-4000-8000-000000000001',archiveSha:'a'.repeat(64),manifestSha:'b'.repeat(64)}));\n`,{mode:0o700});
  const result=await execute(process.execPath,[resolve('tools/ops/deploy/release.mjs'),'deploy',configuration,record,'CONFIRM_LOCAL_RELEASE'],{env:{...process.env,PATH:dir+':'+process.env['PATH'],SYNTHETIC_RELEASE_CALLS:calls}}).then(value=>({code:0,...value}),error=>error as {code:number;stdout:string});
  expect(result.code).toBe(1);expect.soft(result.stdout).toContain('DEPLOYMENT_RECORD_EXISTS');
  expect(await readFile(record,'utf8')).toBe('SYNTHETIC PRIOR RECORD\n');
  expect(await readFile(calls,'utf8').catch(()=>'' )).toBe('');
 }finally{await rm(dir,{recursive:true,force:true});}
});
// Release preflight requires POSIX modes, and the Docker fixture uses a POSIX shebang.
it.skipIf(process.platform === 'win32').each([true,false])('OPS-02 newly claimed record keeps safe backup and final phase when migration failure is %s',async(fail)=>{
 const dir=await mkdtemp(join(tmpdir(),'hms-release-owned-record-'));
 try{
  const calls=join(dir,'calls'),runtime=join(dir,'runtime.env'),configuration=join(dir,'deployment.env'),record=join(dir,'record.json');
  await writeFile(runtime,'SYNTHETIC_ONLY=true\n',{mode:0o600});
  await writeFile(configuration,`V2_RELEASE_IMAGE=local/synthetic:aaaaaaaaaaaa\nV2_EDGE_IMAGE=local/synthetic:bbbbbbbbbbbb\nV2_RUNTIME_ENV_FILE=${runtime}\nV2_BACKUP_HOST_DIRECTORY=${dir}\n`,{mode:0o600});
  await writeFile(join(dir,'docker'),`#!${process.execPath}\nconst fs=require('node:fs');const record=JSON.parse(fs.readFileSync(process.env.SYNTHETIC_RELEASE_RECORD,'utf8'));fs.appendFileSync(process.env.SYNTHETIC_RELEASE_CALLS,record.state+':'+record.phase+'\\n');if(process.argv.includes('backup-now'))process.stdout.write(JSON.stringify({id:'00000000-0000-4000-8000-000000000001',archiveSha:'a'.repeat(64),manifestSha:'b'.repeat(64)}));if(process.env.SYNTHETIC_RELEASE_FAIL==='yes'&&process.argv.some(v=>v.endsWith('migrate-cli.js'))){process.stderr.write('SYNTHETIC_PRIVATE_PROCESS_DETAIL');process.exitCode=1;}\n`,{mode:0o700});
  const result=await execute(process.execPath,[resolve('tools/ops/deploy/release.mjs'),'deploy',configuration,record,'CONFIRM_LOCAL_RELEASE'],{env:{...process.env,PATH:dir+':'+process.env['PATH'],SYNTHETIC_RELEASE_CALLS:calls,SYNTHETIC_RELEASE_RECORD:record,SYNTHETIC_RELEASE_FAIL:fail?'yes':'no'}}).then(value=>({code:0,...value}),error=>error as {code:number;stdout:string});
  expect(result.code).toBe(fail?1:0);expect(result.stdout).not.toContain('SYNTHETIC_PRIVATE_PROCESS_DETAIL');
  const text=await readFile(record,'utf8'),saved=JSON.parse(text) as {state:string;phase:string;backup:{id:string};errorCode?:string};expect(text).not.toContain('SYNTHETIC_PRIVATE_PROCESS_DETAIL');
  expect(saved.state).toBe(fail?'FAILED':'SUCCEEDED');expect(saved.phase).toBe(fail?'MIGRATION':'READY');expect(saved.backup.id).toBe('00000000-0000-4000-8000-000000000001');
  if(fail)expect(saved.errorCode).toBe('DEPLOYMENT_MIGRATION_FAILED');
  expect(await readFile(calls,'utf8')).toBe('PREPARING:BACKUP\nPREPARING:MIGRATION\n'+(fail?'':'PREPARING:READINESS\n'));
 }finally{await rm(dir,{recursive:true,force:true});}
});
