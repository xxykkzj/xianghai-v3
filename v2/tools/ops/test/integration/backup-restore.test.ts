import { PassThrough } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { legacyBackupFixture } from '../legacy-backup-fixture.js';
import { externalPostgresRunner } from '../external-pg-runner.js';
import { createProtectedDraftVault } from '@hms/domain/server';
import { previewRecovery, resumeRecovery } from '../../src/recovery.js';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDatabase, initializeEnvironment, migrate, type JsonValue } from '@hms/db';
import { seedSyntheticStaff } from '@hms/uat-data';
import { integrationPersonalDataConfig } from '../../../../apps/api/src/integration/personal-data-test-config.js';
import { personalDataServices } from '../../../../apps/api/src/personal-data.js';
import { validateEnvironment } from '../../../../packages/db/src/environment.js';
import { createBackup, restoreBackup, type PgRunner } from '../../src/backup.js';
const basePersonal=integrationPersonalDataConfig(),personal={...basePersonal,draftEncryptionKeys:{...basePersonal.draftEncryptionKeys,'archived-draft-v1':Buffer.alloc(32,96)}},keys={activeVersion:'backup-test-v1',keys:{'backup-test-v1':Buffer.alloc(32,91)}};
let admin:ReturnType<typeof createDatabase>,source:ReturnType<typeof createDatabase>,sourceUrl:string,sourceName:string,directory:string,runner:PgRunner,backup:Awaited<ReturnType<typeof createBackup>>;
const personId=randomUUID(),unknownId=randomUUID(),sourceMarkerToken=randomUUID();
async function emptyRestore<T>(body:(url:string,db:ReturnType<typeof createDatabase>)=>Promise<T>){
 const name=`hms_test_restore_${randomUUID().replaceAll('-','')}`,url=new URL(inject('databaseUrl'));url.pathname=`/${name}`;
 await admin.pool.query(`CREATE DATABASE "${name}"`);const db=createDatabase(url.href);
 try{return await body(url.href,db);}finally{await db.destroy();await admin.pool.query(`DROP DATABASE "${name}"`);}
}
async function isolatedSource<T>(body:(source:ReturnType<typeof createDatabase>,url:string)=>Promise<T>){
 const name=`hms_test_backup_case_${randomUUID().replaceAll('-','')}`,url=new URL(inject('databaseUrl'));url.pathname=`/${name}`;await admin.pool.query(`CREATE DATABASE "${name}"`);const db=createDatabase(url.href);
 try{await migrate(db.pool);await initializeEnvironment(db.pool,url.href,'TEST',sourceMarkerToken);await seedSyntheticStaff(db.db);return await body(db,url.href);}finally{await db.destroy();await admin.pool.query(`DROP DATABASE "${name}"`);}
}
beforeAll(async()=>{
 admin=createDatabase(inject('databaseUrl'));const address=new URL(inject('databaseUrl'));
 if(process.env['V2_TEST_DATABASE_URL']!==undefined){
  const version=await admin.pool.query<{server_version_num:string}>('SHOW server_version_num');
  runner=externalPostgresRunner(Math.floor(Number(version.rows[0]?.server_version_num)/10000));
 }else{
 const container=execFileSync('docker',['ps','--filter',`publish=${address.port}`,'--format','{{.ID}}'],{encoding:'utf8'}).trim();
 if(!/^[a-f0-9]{12,64}$/u.test(container))throw new Error('SYNTHETIC_PG_CONTAINER_NOT_UNIQUE');
 runner=(tool,args,connection)=>{
  const url=new URL(connection),env={...process.env,PGHOST:'127.0.0.1',PGPORT:'5432',PGDATABASE:decodeURIComponent(url.pathname.slice(1)),PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password)};
  const child=spawn('docker',['exec','-i','-e','PGHOST','-e','PGPORT','-e','PGDATABASE','-e','PGUSER','-e','PGPASSWORD',container,tool,...args],{env,stdio:['pipe','pipe','pipe']});child.stderr.resume();
  return {stdout:child.stdout,stdin:child.stdin,done:new Promise<void>((resolve,reject)=>{child.once('error',()=>reject(new Error('SYNTHETIC_PG_TOOL_FAILED')));child.once('exit',code=>code===0?resolve():reject(new Error('SYNTHETIC_PG_TOOL_FAILED')));})};
 };
 }
 sourceName=`hms_test_backup_${randomUUID().replaceAll('-','')}`;address.pathname=`/${sourceName}`;sourceUrl=address.href;
 await admin.pool.query(`CREATE DATABASE "${sourceName}"`);source=createDatabase(sourceUrl);await migrate(source.pool);await initializeEnvironment(source.pool,sourceUrl,'TEST',sourceMarkerToken);await seedSyntheticStaff(source.db);
 const vault=personalDataServices(personal)!.identity,number='SYNTHETIC-BACKUP-PASSPORT';
 await source.db.insertInto('person').values({id:personId,name:'合成恢复客人',gender:'FEMALE',phone:null}).execute();
 await source.db.insertInto('person_identity').values({person_id:personId,doc_type:'PASSPORT',number_encrypted:JSON.parse(JSON.stringify(vault.encrypt(number,{personId,documentType:'PASSPORT'}))) as JsonValue,number_hmac:vault.fingerprint('PASSPORT',number),masked:'SY***RT'}).execute();
 await source.db.insertInto('outbox').values({id:unknownId,topic:'reservation.updated',payload:{entityId:personId},state:'UNKNOWN',last_error:'SAFE_UNKNOWN',completed_at:null}).execute();
 await source.db.insertInto('dingtalk_identity').values({id:randomUUID(),corp_id:'synthetic-corp',user_id:'synthetic-original-front',staff_id:'00000000-0000-4000-8000-000000000002'}).execute();
 const oldDraftId=randomUUID(),oldDraft=createProtectedDraftVault({activeKeyVersion:'archived-draft-v1',encryptionKeys:personal.draftEncryptionKeys});
 await source.db.insertInto('reservation_draft').values({id:oldDraftId,actor_id:'00000000-0000-4000-8000-000000000002',payload_encrypted:JSON.parse(JSON.stringify(oldDraft.encrypt({source:'FRONT_DESK',members:[]},{draftId:oldDraftId,actorId:'00000000-0000-4000-8000-000000000002'}))) as JsonValue}).execute();
 directory=await mkdtemp(join(tmpdir(),'hms-m10-backup-'));
 backup=await createBackup({connectionString:sourceUrl,purpose:'test',directory,keys,personal,runner});
},60_000);
afterAll(async()=>{await source?.destroy();if(admin){await admin.pool.query(`DROP DATABASE IF EXISTS "${sourceName}"`);await admin.destroy();}if(directory)await rm(directory,{recursive:true,force:true});});
describe('OPS-02 OPS-03 OPS-04 real encrypted PostgreSQL backup and empty-copy restoration',()=>{
 it('restores the exact ledger, each row, staff identities and decryptable document; preserves UNKNOWN and quarantines all runtime work',()=>emptyRestore(async(connectionString,db)=>{
  const result=await restoreBackup({connectionString,purpose:'test',markerToken:randomUUID(),directory,backupId:backup.id,expectedArchiveSha:backup.archiveSha,expectedSourceMarkerToken:sourceMarkerToken,keys,personal,runner});
  expect(result).toMatchObject({backupId:backup.id,tableCount:backup.tableCount,rowCount:backup.rowCount,recoveryRequired:true});
  expect((await db.db.selectFrom('person').selectAll().where('id','=',personId).executeTakeFirst())?.name).toBe('合成恢复客人');
  expect((await db.db.selectFrom('staff_role').selectAll().execute()).length).toBe(3);
  expect((await db.db.selectFrom('dingtalk_identity').select('staff_id').where('user_id','=','synthetic-original-front').executeTakeFirst())?.staff_id).toBe('00000000-0000-4000-8000-000000000002');
  expect((await db.db.selectFrom('outbox').select('state').where('id','=',unknownId).executeTakeFirst())?.state).toBe('UNKNOWN');
  await expect(validateEnvironment(db.pool,connectionString,'test')).rejects.toThrow('RESTORE_RECONCILIATION_REQUIRED');
  expect((await readFile(join(directory,`${backup.id}.bin`))).includes(Buffer.from('SYNTHETIC-BACKUP-PASSPORT'))).toBe(false);
  expect((await readFile(join(directory,`${backup.id}.json`),'utf8'))).not.toContain('合成恢复客人');
 }),60_000);
 it('rejects wrong artifact digest before creating target schema',()=>emptyRestore(async(connectionString,db)=>{
  await expect(restoreBackup({connectionString,purpose:'test',markerToken:randomUUID(),directory,backupId:backup.id,expectedArchiveSha:'a'.repeat(64),expectedSourceMarkerToken:sourceMarkerToken,keys,personal,runner})).rejects.toThrow('BACKUP_DIGEST_MISMATCH');
  await expect(restoreBackup({connectionString,purpose:'test',markerToken:randomUUID(),directory,backupId:backup.id,expectedArchiveSha:backup.archiveSha,expectedSourceMarkerToken:randomUUID(),keys,personal,runner})).rejects.toThrow('BACKUP_SOURCE_MISMATCH');
  expect((await db.pool.query<{relation:string|null}>("SELECT to_regclass('public.staff')::text AS relation")).rows[0]?.relation).toBeNull();
 }));
 it('rejects missing identity version or wrong archive key before restoring any table',()=>emptyRestore(async(connectionString,db)=>{
  await expect(restoreBackup({connectionString,purpose:'test',markerToken:randomUUID(),directory,backupId:backup.id,expectedArchiveSha:backup.archiveSha,expectedSourceMarkerToken:sourceMarkerToken,keys,personal:{...personal,encryptionKeys:{'other-v1':Buffer.alloc(32,92)},activeKeyVersion:'other-v1'},runner})).rejects.toThrow('RESTORE_IDENTITY_INTEGRITY_FAILED');
  await expect(restoreBackup({connectionString,purpose:'test',markerToken:randomUUID(),directory,backupId:backup.id,expectedArchiveSha:backup.archiveSha,expectedSourceMarkerToken:sourceMarkerToken,keys,personal:basePersonal,runner})).rejects.toThrow('RESTORE_PROTECTED_DATA_INTEGRITY_FAILED');
  await expect(restoreBackup({connectionString,purpose:'test',markerToken:randomUUID(),directory,backupId:backup.id,expectedArchiveSha:backup.archiveSha,expectedSourceMarkerToken:sourceMarkerToken,keys:{activeVersion:'backup-test-v1',keys:{'backup-test-v1':Buffer.alloc(32,99)}},personal,runner})).rejects.toThrow('BACKUP_MANIFEST_INVALID');
  expect((await db.pool.query<{relation:string|null}>("SELECT to_regclass('public.staff')::text AS relation")).rows[0]?.relation).toBeNull();
 }));
 it('refuses nonempty targets without changing sentinel data and rejects an ordinary target purpose',()=>emptyRestore(async(connectionString,db)=>{
  await db.pool.query('CREATE TABLE retained_sentinel(value text)');await db.pool.query("INSERT INTO retained_sentinel VALUES('keep')");
  await expect(restoreBackup({connectionString,purpose:'test',markerToken:randomUUID(),directory,backupId:backup.id,expectedArchiveSha:backup.archiveSha,expectedSourceMarkerToken:sourceMarkerToken,keys,personal,runner})).rejects.toThrow('DATABASE_NOT_EMPTY');
  expect((await db.pool.query<{value:string}>('SELECT value FROM retained_sentinel')).rows[0]?.value).toBe('keep');
  await expect(restoreBackup({connectionString:sourceUrl,purpose:'test',markerToken:randomUUID(),directory,backupId:backup.id,expectedArchiveSha:backup.archiveSha,expectedSourceMarkerToken:sourceMarkerToken,keys,personal,runner})).rejects.toThrow('RESTORE_TARGET_REQUIRED');
 }));
 it('requires exact restored manifest, a current snapshot and no unresolved external effects before explicit release',()=>emptyRestore(async(connectionString,db)=>{
  const markerToken=randomUUID(),restored=await restoreBackup({connectionString,purpose:'test',markerToken,directory,backupId:backup.id,expectedArchiveSha:backup.archiveSha,expectedSourceMarkerToken:sourceMarkerToken,keys,personal,runner});
  const context={connectionString,purpose:'test' as const,markerToken,actorId:'00000000-0000-4000-8000-000000000001',key:Buffer.alloc(32,95),backupId:backup.id,manifestSha:restored.manifestSha};
  await expect(previewRecovery(db.pool,{...context,manifestSha:'a'.repeat(64)})).rejects.toThrow('RECOVERY_BINDING_INVALID');
  const blocked=await previewRecovery(db.pool,context);expect(blocked.blocked).toBe(true);
  await expect(resumeRecovery(db.pool,context,{snapshot:blocked.snapshot,confirmed:true})).rejects.toThrow('RECOVERY_EXTERNAL_RECONCILIATION_REQUIRED');
  await db.db.updateTable('outbox').set({state:'SKIPPED',completed_at:new Date(),last_error:'SYNTHETIC_RECONCILIATION'}).where('id','=',unknownId).execute();
  await expect(resumeRecovery(db.pool,context,{snapshot:blocked.snapshot,confirmed:true})).rejects.toThrow('RECOVERY_SNAPSHOT_STALE');
  const clear=await previewRecovery(db.pool,context);expect(clear.pending).toEqual([]);
  expect(await resumeRecovery(db.pool,context,{snapshot:clear.snapshot,confirmed:true})).toMatchObject({recoveryRequired:false,ordinaryStartupAllowed:false});
  await expect(validateEnvironment(db.pool,connectionString,'test')).rejects.toThrow('RESTORE_RECONCILIATION_REQUIRED');
 }),60_000);

 it.each(['approval','job'] as const)('blocks restored %s work even when outbox/backfill/device queues are empty',kind=>emptyRestore(async(connectionString,db)=>{
  const markerToken=randomUUID(),restored=await restoreBackup({connectionString,purpose:'test',markerToken,directory,backupId:backup.id,expectedArchiveSha:backup.archiveSha,expectedSourceMarkerToken:sourceMarkerToken,keys,personal,runner});
  await db.db.updateTable('outbox').set({state:'SKIPPED',completed_at:new Date(),last_error:'SYNTHETIC_RECONCILIATION'}).where('id','=',unknownId).execute();
  const id=randomUUID();
  if(kind==='approval')await db.db.insertInto('approval_inbox').values({id,scope_id:'synthetic-restore',instance_id:id,template_id:'synthetic-template',processing_state:'RECEIVED'}).execute();
  else{await db.pool.query("SELECT m0_jobs.create_queue('synthetic-restore','{\"policy\":\"standard\"}'::jsonb)");await db.pool.query("INSERT INTO m0_jobs.job(id,name,data) VALUES($1,'synthetic-restore','{}')",[id]);}
  const context={connectionString,purpose:'test' as const,markerToken,actorId:'00000000-0000-4000-8000-000000000001',key:Buffer.alloc(32,95),backupId:backup.id,manifestSha:restored.manifestSha};
  const preview=await previewRecovery(db.pool,context);expect(preview.blocked).toBe(true);expect(preview.pending).toContainEqual(expect.objectContaining({id}));
  await expect(resumeRecovery(db.pool,context,{snapshot:preview.snapshot,confirmed:true})).rejects.toThrow('RECOVERY_EXTERNAL_RECONCILIATION_REQUIRED');
 }),60_000);


 it('restores an actual v1 archive with identity, blacklist and historical protected-key probes',async()=>{
  const blacklistId=randomUUID(),vault=personalDataServices(personal)!.identity,number='SYNTHETIC-LEGACY-BLACKLIST';
  await source.db.insertInto('blacklist_entry').values({id:blacklistId,name:'合成名单',reason:'合成核验',document_type:'PASSPORT',document_masked:'SY***',number_hmac:vault.fingerprint('PASSPORT',number),number_encrypted:JSON.parse(JSON.stringify(vault.encrypt(number,{personId:`blacklist:${blacklistId}`,documentType:'PASSPORT'}))) as JsonValue}).execute();
  const legacy=await legacyBackupFixture(source.pool,sourceUrl,directory,keys,personal,runner);
  await emptyRestore(async(connectionString,db)=>{
   await expect(restoreBackup({connectionString,purpose:'test',markerToken:randomUUID(),directory,backupId:legacy.id,expectedArchiveSha:legacy.archiveSha,expectedSourceMarkerToken:sourceMarkerToken,keys,personal:basePersonal,runner})).rejects.toThrow('RESTORE_PROTECTED_DATA_INTEGRITY_FAILED');
   expect((await db.pool.query<{relation:string|null}>("SELECT to_regclass('public.staff')::text AS relation")).rows[0]?.relation).toBeNull();
   const restored=await restoreBackup({connectionString,purpose:'test',markerToken:randomUUID(),directory,backupId:legacy.id,expectedArchiveSha:legacy.archiveSha,expectedSourceMarkerToken:sourceMarkerToken,keys,personal,runner});
   expect(restored.rowCount).toBe(legacy.rowCount);expect((await db.db.selectFrom('person_identity').selectAll().execute())).toHaveLength(1);expect((await db.db.selectFrom('blacklist_entry').select('id').where('id','=',blacklistId).execute())).toHaveLength(1);
  });
 },60_000);
 it('retains duplicate Unicode rows independent of physical order and rejects same-count multiplicity changes',async()=>{
  await source.pool.query('CREATE TABLE backup_duplicate_probe(value text)');await source.pool.query("INSERT INTO backup_duplicate_probe VALUES('合成甲'),('合成甲'),('合成乙')");
  try{
   const copied=await createBackup({connectionString:sourceUrl,purpose:'test',directory,keys,personal,runner});
   for(const changed of [false,true])await emptyRestore(async(connectionString,db)=>{
    const rewritten:PgRunner=(tool,args,url)=>{const process=runner(tool,args,url);return {...process,done:process.done.then(async()=>{if(tool==='pg_restore'){await db.pool.query('DELETE FROM backup_duplicate_probe');await db.pool.query(changed?"INSERT INTO backup_duplicate_probe VALUES('合成乙'),('合成乙'),('合成甲')":"INSERT INTO backup_duplicate_probe VALUES('合成乙'),('合成甲'),('合成甲')");}})};};
    const restored=restoreBackup({connectionString,purpose:'test',markerToken:randomUUID(),directory,backupId:copied.id,expectedArchiveSha:copied.archiveSha,expectedSourceMarkerToken:sourceMarkerToken,keys,personal,runner:rewritten});
    if(changed)await expect(restored).rejects.toThrow('RESTORE_RECONCILIATION_MISMATCH');else expect((await restored).rowCount).toBe(copied.rowCount);
   });
  }finally{await source.pool.query('DROP TABLE backup_duplicate_probe');}
 },60_000);
 it('uses one exported snapshot when the source changes after hashing but before pg_dump starts and verifies restored values across session timezones',async()=>{
  const late=randomUUID();
  const concurrent:PgRunner=(tool,args,url)=>{
   if(tool!=='pg_dump')return runner(tool,args,url);const stdout=new PassThrough(),stdin=new PassThrough();stdin.resume();
   const done=(async()=>{await source.pool.query("INSERT INTO audit_event(id,action,entity_type,entity_id,before_after,request_id) VALUES($1,'synthetic.late','synthetic','late','{}','synthetic')",[late]);const actual=runner(tool,args,url);actual.stdin.end();await Promise.all([pipeline(actual.stdout,stdout),actual.done]);})();
   return {stdout,stdin,done};
  };
  const copied=await createBackup({connectionString:sourceUrl,purpose:'test',directory,keys,personal,runner:concurrent});
  expect((await source.pool.query('SELECT id FROM audit_event WHERE id=$1',[late])).rows).toHaveLength(1);
  await emptyRestore(async(connectionString,db)=>{
   // New connections in this isolated target differ from source default timezone.
   const name=new URL(connectionString).pathname.slice(1);await admin.pool.query(`ALTER DATABASE "${name}" SET timezone='Pacific/Auckland'`);
   const restored=await restoreBackup({connectionString,purpose:'test',markerToken:randomUUID(),directory,backupId:copied.id,expectedArchiveSha:copied.archiveSha,expectedSourceMarkerToken:sourceMarkerToken,keys,personal,runner});
   expect(restored.rowCount).toBe(copied.rowCount);expect((await db.pool.query('SELECT id FROM audit_event WHERE id=$1',[late])).rows).toHaveLength(0);
  });
 },60_000);
 it('keeps the manifest bounded when authenticated historical-key payload samples exceed the old 16 MiB limit',()=>isolatedSource(async(source,sourceUrl)=>{
  const ids:string[]=[],draftEncryptionKeys:Record<string,Uint8Array>={...personal.draftEncryptionKeys};let sampleBytes=0;
  {
   for(let i=0;i<8;i++){
    const version=`large-v${i}`,id=randomUUID();draftEncryptionKeys[version]=Buffer.alloc(32,130+i);const vault=createProtectedDraftVault({activeKeyVersion:version,encryptionKeys:draftEncryptionKeys});
    const encrypted=vault.encrypt({synthetic:'x'.repeat(1_700_000)},{draftId:id,actorId:'00000000-0000-4000-8000-000000000002'});sampleBytes+=Buffer.byteLength(JSON.stringify(encrypted));
    await source.db.insertInto('reservation_draft').values({id,actor_id:'00000000-0000-4000-8000-000000000002',payload_encrypted:JSON.parse(JSON.stringify(encrypted)) as JsonValue}).execute();ids.push(id);
   }
   expect(sampleBytes).toBeGreaterThan(16*1024**2);const bigPersonal={...personal,draftEncryptionKeys};
   const copied=await createBackup({connectionString:sourceUrl,purpose:'test',directory,keys,personal:bigPersonal,runner});
   expect((await stat(join(directory,`${copied.id}.json`))).size).toBeLessThan(100_000);
   await emptyRestore(async(connectionString,db)=>{
    await expect(restoreBackup({connectionString,purpose:'test',markerToken:randomUUID(),directory,backupId:copied.id,expectedArchiveSha:copied.archiveSha,expectedSourceMarkerToken:sourceMarkerToken,keys,personal,runner})).rejects.toThrow('RESTORE_PROTECTED_DATA_INTEGRITY_FAILED');
    expect((await db.pool.query<{relation:string|null}>("SELECT to_regclass('public.staff')::text AS relation")).rows[0]?.relation).toBeNull();
    const restored=await restoreBackup({connectionString,purpose:'test',markerToken:randomUUID(),directory,backupId:copied.id,expectedArchiveSha:copied.archiveSha,expectedSourceMarkerToken:sourceMarkerToken,keys,personal:bigPersonal,runner});expect(restored.rowCount).toBe(copied.rowCount);
    expect((await db.db.selectFrom('reservation_draft').select('id').where('id','in',ids).execute())).toHaveLength(8);
   });
  }
 }),90_000);
 it.each(['identity','protected'] as const)('authenticates every %s envelope beyond the first cursor batch',kind=>isolatedSource(async(source,sourceUrl)=>{
  {
   for(let i=0;i<26;i++){
    const id=randomUUID();
    if(kind==='protected'){
     const encrypted=personalDataServices(personal)!.drafts.encrypt({synthetic:i},{draftId:id,actorId:'00000000-0000-4000-8000-000000000002'});
     await source.db.insertInto('reservation_draft').values({id,actor_id:'00000000-0000-4000-8000-000000000002',payload_encrypted:JSON.parse(JSON.stringify(i===25?{...encrypted,tag:Buffer.alloc(16,0).toString('base64url')}:encrypted)) as JsonValue}).execute();
    }else{
     const vault=personalDataServices(personal)!.identity,number=`SYNTHETIC-CURSOR-${i}`,encrypted=vault.encrypt(number,{personId:id,documentType:'PASSPORT'});
     await source.db.insertInto('person').values({id,name:'合成核验',gender:'MALE'}).execute();await source.db.insertInto('person_identity').values({person_id:id,doc_type:'PASSPORT',masked:'SY***',number_hmac:vault.fingerprint('PASSPORT',number),number_encrypted:JSON.parse(JSON.stringify(i===25?{...encrypted,tag:Buffer.alloc(16,0).toString('base64url')}:encrypted)) as JsonValue}).execute();
    }
   }
   await expect(createBackup({connectionString:sourceUrl,purpose:'test',directory,keys,personal,runner})).rejects.toThrow(kind==='identity'?'BACKUP_IDENTITY_VALIDATION_FAILED':'BACKUP_PROTECTED_VALIDATION_FAILED');
  }
 }));
 it('backs up and restores more than 150000 append-only audit rows with a bounded manifest',async()=>{
  await source.pool.query("INSERT INTO audit_event(id,actor_id,action,entity_type,entity_id,before_after,request_id) SELECT gen_random_uuid(),NULL,'synthetic.scale','synthetic',n::text,jsonb_build_object('ordinal',n),'synthetic-scale' FROM generate_series(1,150001) n");
  const large=await createBackup({connectionString:sourceUrl,purpose:'test',directory,keys,personal,runner});
  expect(large.rowCount).toBeGreaterThan(150000);
  expect((await stat(join(directory,`${large.id}.json`))).size).toBeLessThan(100_000);
  await emptyRestore(async(connectionString,db)=>{
   const result=await restoreBackup({connectionString,purpose:'test',markerToken:randomUUID(),directory,backupId:large.id,expectedArchiveSha:large.archiveSha,expectedSourceMarkerToken:sourceMarkerToken,keys,personal,runner});
   expect(result.rowCount).toBe(large.rowCount);
   expect((await db.pool.query<{count:string}>("SELECT count(*) FROM audit_event WHERE action='synthetic.scale'")).rows[0]?.count).toBe('150001');
  });
 },120_000);

});
