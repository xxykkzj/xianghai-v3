/** Explicit opt-in real TEST-database benchmark, never part of routine unit tests.
 * pnpm exec tsx tools/ops/test/backup-scale.ts /absolute/private/report.json
 * External: V2_TEST_DATABASE_URL + matching V2_TEST_PG_DUMP/V2_TEST_PG_RESTORE.
 * The standard empty TEST database guard is mandatory in either mode. */
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, lstat, stat, rm, writeFile } from 'node:fs/promises';
import { tmpdir, platform, arch, cpus, totalmem } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { createDatabase, markerDigest } from '@hms/db';
import { prepareTestDatabase } from '@hms/db/testing';
import { seedSyntheticStaff } from '@hms/uat-data';
import { integrationPersonalDataConfig } from '../../../apps/api/src/integration/personal-data-test-config.js';
import { createBackup, restoreBackup } from '../src/backup.js';
import { testPgRunner } from './pg-test-runner.js';
async function measured<T>(body:()=>Promise<T>){
 const before=process.memoryUsage();let peakRss=before.rss,peakHeap=before.heapUsed;const start=performance.now();
 const sample=()=>{const current=process.memoryUsage();peakRss=Math.max(peakRss,current.rss);peakHeap=Math.max(peakHeap,current.heapUsed);};const timer=setInterval(sample,10);
 try{const result=await body();sample();return {result,milliseconds:performance.now()-start,nodeRssBeforeBytes:before.rss,nodeRssPeakBytes:peakRss,nodeHeapPeakBytes:peakHeap,nodeLifetimeMaxRssKiB:process.resourceUsage().maxRSS};}finally{clearInterval(timer);}
}
async function main(){
 const output=process.argv[2];if(!output||!isAbsolute(output)||process.argv.length!==3)throw new Error('PRIVATE_REPORT_PATH_REQUIRED');await mkdir(dirname(output),{recursive:true,mode:0o700});const outputDir=await lstat(dirname(output));if(!outputDir.isDirectory()||outputDir.isSymbolicLink()||(outputDir.mode&0o077)!==0)throw new Error('PRIVATE_REPORT_DIRECTORY_REQUIRED');
 const startedAt=new Date().toISOString(),personal=integrationPersonalDataConfig(),keys={activeVersion:'scale-v1',keys:{'scale-v1':Buffer.alloc(32,91)}},database=await prepareTestDatabase();let directory:string|undefined;
 const reports:unknown[]=[],createdRestores=new Set<string>();let completed=false,artifactsRemoved=false,harnessClosed=false;const pgVersion=(await database.pool.query<{server_version:string}>('SHOW server_version')).rows[0]!.server_version;
 try{
  await database.pool.query('UPDATE environment_marker SET token_hash=$1',[markerDigest(sourceToken)]);await seedSyntheticStaff(database.db);const runner=await testPgRunner(database.pool,database.connectionString);directory=await mkdtemp(join(tmpdir(),'hms-backup-scale-'));let previous=0;
  // Synthetic append-only audit growth, not a forecast of real monastery traffic.
  for(const rows of [150001,1_000_000]){
   const insert=await measured(()=>database.pool.query("INSERT INTO audit_event(id,actor_id,action,entity_type,entity_id,before_after,request_id) SELECT gen_random_uuid(),NULL,'synthetic.scale','synthetic',n::text,jsonb_build_object('ordinal',n),'synthetic-scale' FROM generate_series($1::integer,$2::integer) n",[previous+1,rows]));previous=rows;
   const backed=await measured(()=>createBackup({connectionString:database.connectionString,purpose:'test',directory:directory!,keys,personal,runner}));
   const name=`hms_test_restore_scale_${randomUUID().replaceAll('-','')}`,url=new URL(database.connectionString);url.pathname=`/${name}`;await database.pool.query(`CREATE DATABASE "${name}"`);createdRestores.add(name);const target=createDatabase(url.href);
   try{
    const restored=await measured(()=>restoreBackup({connectionString:url.href,purpose:'test',markerToken:randomUUID(),directory:directory!,backupId:backed.result.id,expectedArchiveSha:backed.result.archiveSha,expectedSourceMarkerToken:sourceToken,keys,personal,runner}));
    const actual=(await target.pool.query<{count:string;minimum:string;maximum:string}>("SELECT count(*)::text AS count,min((before_after->>'ordinal')::integer)::text AS minimum,max((before_after->>'ordinal')::integer)::text AS maximum FROM audit_event WHERE action='synthetic.scale'")).rows[0]!;
    if(actual.count!==String(rows)||actual.minimum!=='1'||actual.maximum!==String(rows)||restored.result.rowCount!==backed.result.rowCount)throw new Error('SCALE_RECONCILIATION_FAILED');
    const {result:_insert,...insertMetrics}=insert,{result:backup,...backupMetrics}=backed,{result:restore,...restoreMetrics}=restored;void _insert;
    const summary={auditRows:rows,tableCount:backup.tableCount,totalRows:backup.rowCount,archiveBytes:(await stat(join(directory,`${backup.id}.bin`))).size,encryptedManifestBytes:(await stat(join(directory,`${backup.id}.json`))).size,insert:insertMetrics,backup:backupMetrics,restore:restoreMetrics,restoredRows:restore.rowCount};reports.push(summary);console.log(JSON.stringify({stage:'verified',...summary}));
   }finally{await target.destroy();await database.pool.query(`DROP DATABASE "${name}"`);createdRestores.delete(name);}
  }
  completed=true;
 }finally{
  try{if(directory)await rm(directory,{recursive:true,force:true});artifactsRemoved=true;}finally{
   try{await database.close();harnessClosed=true;}finally{await writeFile(output,JSON.stringify({startedAt,finishedAt:new Date().toISOString(),completed,environment:{node:process.version,platform:platform(),arch:arch(),logicalCpus:cpus().length,hostMemoryBytes:totalmem(),postgres:pgVersion,external:process.env['V2_TEST_DATABASE_URL']!==undefined},memoryScope:'Node benchmark process only; 10ms sampled RSS/heap and process lifetime maxRSS. Excludes PostgreSQL server, pg_dump/pg_restore and Docker VM.',reports,cleanup:{ownRestoreDatabasesDropped:createdRestores.size===0,ownArtifactsRemoved:artifactsRemoved,testHarnessClosed:harnessClosed}},null,2),{flag:'wx',mode:0o600});}
  }
 }
 if(!completed||createdRestores.size||!artifactsRemoved||!harnessClosed)throw new Error('SCALE_OR_CLEANUP_INCOMPLETE');
}
const sourceToken=randomUUID();
// Assign a known TEST-only marker before measurements without changing safety checks.
// main's setup updates it immediately after prepareTestDatabase below.
await main().catch(()=>{console.error('SYNTHETIC_BACKUP_SCALE_FAILED');process.exitCode=1;});
