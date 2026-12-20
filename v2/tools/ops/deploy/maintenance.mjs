#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const configuration=process.argv[2];
try{
 if(!configuration)throw new Error();const stat=await lstat(configuration);if(!stat.isFile()||stat.isSymbolicLink()||(stat.mode&0o077)!==0)throw new Error();
 let failed=false;
 for(const command of ['backup','restore-drill']){
  const code=await new Promise(resolve=>{const child=spawn('docker',['compose','--env-file',configuration,'-f',fileURLToPath(new URL('./compose.yml',import.meta.url)),'run','--rm','maintenance','node','apps/api/dist/ops.js',command],{stdio:['ignore','inherit','ignore']});child.once('error',()=>resolve(1));child.once('exit',resolve);});if(code!==0)failed=true;
 }
 process.exitCode=failed?1:0;
}catch{process.stdout.write('{"code":"OPS_SCHEDULER_CONFIG_INVALID"}\n');process.exitCode=1;}
