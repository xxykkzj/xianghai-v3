import { execFileSync, spawn } from 'node:child_process';
import type { Pool } from 'pg';
import type { PgRunner } from '../src/backup.js';
import { externalPostgresRunner } from './external-pg-runner.js';
/** Only the already guarded synthetic test database. External mode never falls
 * back to Docker; local mode uses the exact container published at that port. */
export async function testPgRunner(pool:Pool,connectionString:string):Promise<PgRunner>{
 if(process.env['V2_TEST_DATABASE_URL']!==undefined){const version=await pool.query<{server_version_num:string}>('SHOW server_version_num');return externalPostgresRunner(Math.floor(Number(version.rows[0]?.server_version_num)/10000));}
 const address=new URL(connectionString),container=execFileSync('docker',['ps','--filter',`publish=${address.port}`,'--format','{{.ID}}'],{encoding:'utf8'}).trim();if(!/^[a-f0-9]{12,64}$/u.test(container))throw new Error('SYNTHETIC_PG_CONTAINER_NOT_UNIQUE');
 return (tool,args,connection)=>{
  const url=new URL(connection),env={...process.env,PGHOST:'127.0.0.1',PGPORT:'5432',PGDATABASE:decodeURIComponent(url.pathname.slice(1)),PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password)};
  const child=spawn('docker',['exec','-i','-e','PGHOST','-e','PGPORT','-e','PGDATABASE','-e','PGUSER','-e','PGPASSWORD',container,tool,...args],{env,stdio:['pipe','pipe','pipe'],timeout:600_000,killSignal:'SIGTERM'});child.stderr.resume();
  return {stdout:child.stdout,stdin:child.stdin,done:new Promise<void>((resolve,reject)=>{child.once('error',()=>reject(new Error('SYNTHETIC_PG_TOOL_FAILED')));child.once('exit',code=>code===0?resolve():reject(new Error('SYNTHETIC_PG_TOOL_FAILED')));})};
 };
}
