import { TABLE_ALGORITHM, base64, exact, object, parseBackupManifest, createKeyConfirmations, verifyKeyConfirmations, type BackupManifest, type CurrentManifest, type LegacyTableDigest, type TableDigest, type IdentityProbe } from './backup-manifest.js';
import { assertBackupKeyIsolation } from './key-config.js';
import { protectedKeyVersions, verifyProtectedProbes } from './protected-probes.js';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Writable, type Readable } from 'node:stream';
import type { PoolClient } from 'pg';
import { createDatabase, markerDigest, verifyMigrations } from '@hms/db';
import { assertActualDatabase, assertEmptyDatabase, inspectDatabaseUrl, type DatabasePurpose } from '@hms/db/safety';
import { validateEnvironment } from '../../../packages/db/src/environment.js';
import type { EncryptedIdentity } from '@hms/domain/server';
import { personalDataServices, type PersonalDataConfig } from '../../../apps/api/src/personal-data.js';
export interface BackupKeys {activeVersion:string;keys:Readonly<Record<string,Uint8Array>>}
interface SealedManifest {version:1;id:string;keyVersion:string;nonce:string;tag:string;ciphertext:string}
export interface PgProcess {stdout:Readable;stdin:NodeJS.WritableStream;done:Promise<void>}
export type PgRunner=(tool:'pg_dump'|'pg_restore',args:string[],connectionString:string)=>PgProcess;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
function derived(keys:BackupKeys,version:string,purpose:string):Buffer{
 const key=keys.keys[version];if(!key||key.byteLength!==32||!(/^[A-Za-z0-9._-]{1,64}$/u).test(version))throw new Error('BACKUP_KEY_UNAVAILABLE');
 return createHmac('sha256',key).update(`hms.ops.backup.v1:${purpose}`).digest();
}
/** Never pass credentials in argv or print child stderr/connection URLs. */
export function createNativePgRunner(executables:Readonly<Record<'pg_dump'|'pg_restore',string>>):PgRunner{return (tool,args,connectionString)=>{
 const url=new URL(connectionString);const env={...process.env};for(const name of Object.keys(env))if(name.startsWith('PG'))delete env[name];
 Object.assign(env,{PGHOST:url.hostname,PGPORT:url.port||'5432',PGDATABASE:decodeURIComponent(url.pathname.slice(1)),PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password),PGSSLMODE:url.searchParams.get('sslmode')??'prefer',PGCONNECT_TIMEOUT:'10'});
 const child=spawn(executables[tool],args,{env,stdio:['pipe','pipe','pipe'],timeout:600_000,killSignal:'SIGTERM'});child.stderr.resume();
 const done=new Promise<void>((resolve,reject)=>{child.once('error',()=>reject(new Error('BACKUP_PROCESS_FAILED')));child.once('exit',code=>code===0?resolve():reject(new Error('BACKUP_PROCESS_FAILED')));});
 return {stdout:child.stdout,stdin:child.stdin,done};
};}
export const nativePgRunner=createNativePgRunner({pg_dump:'pg_dump',pg_restore:'pg_restore'});
const quote=(value:string)=>'"'+value.replaceAll('"','""')+'"';
async function tableNames(client:PoolClient){
 const unknown=await client.query<{count:string}>("SELECT count(*) FROM pg_namespace WHERE nspname NOT IN ('public','information_schema','m0_jobs') AND nspname !~ '^pg_'");
 if(unknown.rows[0]?.count!=='0')throw new Error('BACKUP_UNKNOWN_SCHEMA');
 return (await client.query<{schema:string;table:string}>("SELECT n.nspname AS schema,c.relname AS table FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','m0_jobs') AND c.relkind='r' ORDER BY n.nspname,c.relname")).rows;
}
async function canonicalSession(client:PoolClient){
 // Both sides of v2 reconciliation use identical JSON scalar rendering. V1 keeps
 // its original session semantics and original per-row HMAC derivation.
 await client.query("SET LOCAL TIME ZONE 'UTC'");await client.query("SET LOCAL DateStyle='ISO, YMD'");await client.query("SET LOCAL IntervalStyle='postgres'");await client.query('SET LOCAL extra_float_digits=3');
}
function length(value:number){const bytes=Buffer.alloc(8);bytes.writeBigUInt64BE(BigInt(value));return bytes;}
async function tables(client:PoolClient,key:Buffer):Promise<TableDigest[]>{
 const result:TableDigest[]=[];
 for(const name of await tableNames(client)){
  const hash=createHmac('sha256',key).update('hms.ops.table.v2\0');
  for(const field of [TABLE_ALGORITHM,name.schema,name.table]){const bytes=Buffer.from(field,'utf8');hash.update(length(bytes.length)).update(bytes);}
  let count=0;
  // Sorting is performed by PostgreSQL (which may spill to temporary disk), not
  // by accumulating row hashes in Node. C ordering is independent of locale.
  await client.query(`DECLARE ops_rows NO SCROLL CURSOR FOR SELECT to_jsonb(t)::text AS value FROM ${quote(name.schema)}.${quote(name.table)} t ORDER BY (to_jsonb(t)::text) COLLATE "C"`);
  try{for(;;){const batch=await client.query<{value:string}>('FETCH FORWARD 25 FROM ops_rows');if(!batch.rows.length)break;for(const row of batch.rows){const bytes=Buffer.from(row.value,'utf8');hash.update('R').update(length(bytes.length)).update(bytes);count++;if(!Number.isSafeInteger(count))throw new Error('BACKUP_COUNT_UNREPRESENTABLE');}}}finally{await client.query('CLOSE ops_rows');}
  hash.update('C').update(length(count));result.push({...name,algorithm:TABLE_ALGORITHM,count,digest:hash.digest('hex')});
 }
 return result;
}
/** The authenticated v1 list is bounded by its original manifest limit. Verify
 * streamed rows against that sorted list, counting duplicates without generating
 * another complete list or reinterpreting v1 as the new aggregate algorithm. */
async function verifyLegacyTables(client:PoolClient,key:Buffer,expected:readonly LegacyTableDigest[]){
 const names=await tableNames(client);if(names.length!==expected.length)throw new Error('RESTORE_RECONCILIATION_MISMATCH');
 for(const name of names){
  const table=expected.find(entry=>entry.schema===name.schema&&entry.table===name.table);if(!table)throw new Error('RESTORE_RECONCILIATION_MISMATCH');
  const seen=new Uint32Array(table.rows.length);let count=0;
  await client.query(`DECLARE ops_rows NO SCROLL CURSOR FOR SELECT to_jsonb(t)::text AS value FROM ${quote(name.schema)}.${quote(name.table)} t`);
  try{for(;;){const batch=await client.query<{value:string}>('FETCH FORWARD 25 FROM ops_rows');if(!batch.rows.length)break;for(const row of batch.rows){
   const digest=createHmac('sha256',key).update(name.schema+'\0'+name.table+'\0'+row.value).digest('hex');
   let low=0,high=table.rows.length;while(low<high){const middle=Math.floor((low+high)/2);if(table.rows[middle]!<digest)low=middle+1;else high=middle;}
   if(table.rows[low]!==digest)throw new Error('RESTORE_RECONCILIATION_MISMATCH');const first=low;high=table.rows.length;
   while(low<high){const middle=Math.floor((low+high)/2);if(table.rows[middle]!<=digest)low=middle+1;else high=middle;}
   seen[first]=seen[first]!+1;if(seen[first]!>low-first)throw new Error('RESTORE_RECONCILIATION_MISMATCH');count++;
  }}}finally{await client.query('CLOSE ops_rows');}
  if(count!==table.count)throw new Error('RESTORE_RECONCILIATION_MISMATCH');
 }
}
async function identityKeyVersions(client:PoolClient,config:PersonalDataConfig):Promise<string[]>{
 const services=personalDataServices(config);if(!services)throw new Error('BACKUP_PERSONAL_KEYS_REQUIRED');
 const versions=new Set<string>();
 await client.query("DECLARE ops_identity NO SCROLL CURSOR FOR SELECT person_id::text,doc_type,number_encrypted,number_hmac FROM person_identity UNION ALL SELECT 'blacklist:'||id::text,document_type,number_encrypted,number_hmac FROM blacklist_entry WHERE number_encrypted IS NOT NULL");
 try{for(;;){const {rows}=await client.query<{person_id:string;doc_type:string;number_encrypted:EncryptedIdentity;number_hmac:string}>('FETCH FORWARD 25 FROM ops_identity');if(!rows.length)break;
  for(const row of rows){const number=services.identity.decrypt(row.number_encrypted,{personId:row.person_id,documentType:row.doc_type});if(services.identity.fingerprint(row.doc_type,number)!==row.number_hmac)throw new Error('RESTORE_IDENTITY_INTEGRITY_FAILED');versions.add(row.number_encrypted.keyVersion);}
 }}finally{await client.query('CLOSE ops_identity');}
 return [...versions].sort();
}
function verifyProbes(probes:readonly IdentityProbe[],config:PersonalDataConfig){
 try{const services=personalDataServices(config);if(!services)throw new Error();for(const probe of probes){const number=services.identity.decrypt(probe.encrypted,probe);if(services.identity.fingerprint(probe.documentType,number)!==probe.fingerprint)throw new Error();}}catch{throw new Error('RESTORE_IDENTITY_INTEGRITY_FAILED');}
}
async function digestFile(path:string){const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk as Buffer);return hash.digest('hex');}
async function privateDirectory(path:string){await mkdir(path,{recursive:true,mode:0o700});const info=await lstat(path);if(!info.isDirectory()||info.isSymbolicLink()||(info.mode&0o077)!==0)throw new Error('BACKUP_DIRECTORY_NOT_PRIVATE');}
async function regularFile(path:string,maximum=Number.POSITIVE_INFINITY){const info=await lstat(path);if(!info.isFile()||info.isSymbolicLink()||info.size>maximum||(info.mode&0o077)!==0)throw new Error('BACKUP_FILE_INVALID');return info;}
function seal(manifest:BackupManifest,keys:BackupKeys):SealedManifest{
 const nonce=randomBytes(12);const cipher=createCipheriv('aes-256-gcm',derived(keys,keys.activeVersion,'manifest'),nonce);cipher.setAAD(Buffer.from(manifest.id));
 const encrypted=Buffer.concat([cipher.update(JSON.stringify(manifest)),cipher.final()]);
 return {version:1,id:manifest.id,keyVersion:keys.activeVersion,nonce:nonce.toString('base64url'),tag:cipher.getAuthTag().toString('base64url'),ciphertext:encrypted.toString('base64url')};
}
function unseal(value:unknown,id:string,keys:BackupKeys):{manifest:BackupManifest;keyVersion:string}{
 try{
  const raw=object(value);exact(raw,['version','id','keyVersion','nonce','tag','ciphertext']);if(raw['version']!==1||raw['id']!==id||typeof raw['keyVersion']!=='string')throw new Error();
  const sealed:SealedManifest={version:1,id,keyVersion:raw['keyVersion'],nonce:base64(raw['nonce'],12),tag:base64(raw['tag'],16),ciphertext:base64(raw['ciphertext'])};
  const decipher=createDecipheriv('aes-256-gcm',derived(keys,sealed.keyVersion,'manifest'),Buffer.from(sealed.nonce,'base64url'));decipher.setAAD(Buffer.from(id));decipher.setAuthTag(Buffer.from(sealed.tag,'base64url'));
  const manifest=parseBackupManifest(JSON.parse(Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext,'base64url')),decipher.final()]).toString()) as unknown,id);
  return {manifest,keyVersion:sealed.keyVersion};
 }catch{throw new Error('BACKUP_MANIFEST_INVALID');}
}
export async function createBackup(options:{connectionString:string;purpose:DatabasePurpose;markerToken?:string;directory:string;keys:BackupKeys;personal:PersonalDataConfig;runner?:PgRunner;now?:Date;migrationsDir?:string}){
 assertBackupKeyIsolation(options.keys,options.personal);
 const id=randomUUID(),now=options.now??new Date(),runner=options.runner??nativePgRunner;const handle=createDatabase(options.connectionString);const client=await handle.pool.connect();
 let phase='DIRECTORY';
 const part=join(options.directory,`${id}.part`),archive=join(options.directory,`${id}.bin`),manifestPath=join(options.directory,`${id}.json`);
 try{
  await privateDirectory(options.directory);phase='ENVIRONMENT';await validateEnvironment(handle.pool,options.connectionString,options.purpose,options.markerToken);phase='LEDGER';await verifyMigrations(handle.pool,options.migrationsDir);
  phase='SNAPSHOT';await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const snapshot=(await client.query<{snapshot:string}>('SELECT pg_export_snapshot() AS snapshot')).rows[0]!.snapshot;
  const marker=(await client.query<{token_hash:string}>('SELECT token_hash FROM environment_marker')).rows[0]!.token_hash;
  phase='ROW_VALIDATION';await canonicalSession(client);const rowDigests=await tables(client,derived(options.keys,options.keys.activeVersion,'tables-v2'));phase='IDENTITY_VALIDATION';const identityVersions=await identityKeyVersions(client,options.personal);
  const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',derived(options.keys,options.keys.activeVersion,'archive'),nonce);cipher.setAAD(Buffer.from(id));
  phase='DATABASE_EXPORT';const process=runner('pg_dump',['--format=custom','--no-owner','--no-acl',`--snapshot=${snapshot}`],options.connectionString);process.stdin.end();
  await Promise.all([pipeline(process.stdout,cipher,createWriteStream(part,{flags:'wx',mode:0o600})),process.done]);
  phase='PROTECTED_VALIDATION';const protectedVersions=await protectedKeyVersions(client,options.personal);
  const manifest:CurrentManifest={version:2,id,createdAt:now.toISOString(),sourcePurpose:options.purpose,sourceMarkerHash:marker,tables:rowDigests,...createKeyConfirmations(id,options.personal,identityVersions,protectedVersions),archiveSha:await digestFile(part),nonce:nonce.toString('base64url'),tag:cipher.getAuthTag().toString('base64url')};
  parseBackupManifest(manifest,id);
  if(Buffer.byteLength(JSON.stringify(manifest))>16*1024**2)throw new Error('BACKUP_MANIFEST_TOO_LARGE');
  phase='PERSISTENCE';await writeFile(manifestPath,JSON.stringify(seal(manifest,options.keys)),{flag:'wx',mode:0o600});await rename(part,archive);await client.query('COMMIT');
  return {id,archiveSha:manifest.archiveSha,manifestSha:await digestFile(manifestPath),tableCount:rowDigests.length,rowCount:rowDigests.reduce((sum,t)=>sum+t.count,0)};
 }catch{await client.query('ROLLBACK').catch(()=>undefined);await rm(part,{force:true});await rm(manifestPath,{force:true});throw new Error('BACKUP_'+phase+'_FAILED');}
 finally{client.release();await handle.destroy();}
}
export async function restoreBackup(options:{connectionString:string;purpose:'test'|'uat';markerToken:string;directory:string;backupId:string;expectedArchiveSha:string;expectedSourceMarkerToken:string;keys:BackupKeys;personal:PersonalDataConfig;runner?:PgRunner;migrationsDir?:string}){
 assertBackupKeyIsolation(options.keys,options.personal);
 if(!uuid.test(options.backupId)||!/^[a-f0-9]{64}$/u.test(options.expectedArchiveSha))throw new Error('BACKUP_SELECTION_INVALID');
 const expected=inspectDatabaseUrl(options.connectionString,options.purpose);if(!expected.database.includes('_restore_'))throw new Error('RESTORE_TARGET_REQUIRED');
 const archive=join(options.directory,`${options.backupId}.bin`),manifestPath=join(options.directory,`${options.backupId}.json`);await regularFile(archive);await regularFile(manifestPath,24*1024**2);
 const {manifest,keyVersion}=unseal(JSON.parse(await readFile(manifestPath,'utf8')) as unknown,options.backupId,options.keys);
 if(manifest.sourceMarkerHash!==markerDigest(options.expectedSourceMarkerToken))throw new Error('BACKUP_SOURCE_MISMATCH');
 if(manifest.archiveSha!==options.expectedArchiveSha||await digestFile(archive)!==options.expectedArchiveSha)throw new Error('BACKUP_DIGEST_MISMATCH');
 if(manifest.version===1){verifyProbes(manifest.identityProbes,options.personal);verifyProtectedProbes(manifest.protectedProbes,options.personal);}else verifyKeyConfirmations(manifest,options.personal);
 const decrypt=()=>{const stream=createDecipheriv('aes-256-gcm',derived(options.keys,keyVersion,'archive'),Buffer.from(manifest.nonce,'base64url'));stream.setAAD(Buffer.from(manifest.id));stream.setAuthTag(Buffer.from(manifest.tag,'base64url'));return stream;};
 // Authenticate the entire archive before giving any plaintext SQL to pg_restore.
 await pipeline(createReadStream(archive),decrypt(),new Writable({write(_chunk,_encoding,done){done();}}));
 const handle=createDatabase(options.connectionString),client=await handle.pool.connect();
 try{
  await assertActualDatabase(client,expected.database,options.purpose);await client.query('SELECT pg_advisory_lock(734918238412976::bigint)');await assertEmptyDatabase(client);
  const process=(options.runner??nativePgRunner)('pg_restore',['--exit-on-error','--single-transaction','--no-owner','--no-acl',`--dbname=${expected.database}`],options.connectionString);process.stdout.resume();
  await Promise.all([pipeline(createReadStream(archive),decrypt(),process.stdin),process.done]);
  await verifyMigrations(handle.pool,options.migrationsDir);
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
  if(manifest.version===1)await verifyLegacyTables(client,derived(options.keys,keyVersion,'rows'),manifest.tables);
  else{await canonicalSession(client);const actual=await tables(client,derived(options.keys,keyVersion,'tables-v2'));const expected=new Map(manifest.tables.map(table=>[JSON.stringify([table.schema,table.table]),table]));if(actual.length!==expected.size||actual.some(table=>{const before=expected.get(JSON.stringify([table.schema,table.table]));return !before||before.count!==table.count||before.digest!==table.digest;}))throw new Error('RESTORE_RECONCILIATION_MISMATCH');}
  await identityKeyVersions(client,options.personal);await protectedKeyVersions(client,options.personal);
  const manifestSha=await digestFile(manifestPath);
  await client.query('UPDATE environment_marker SET purpose=$1,token_hash=$2,recovery_required=true,recovery_backup_id=$3,recovery_manifest_sha=$4',[options.purpose==='test'?'TEST':'UAT',markerDigest(options.markerToken),manifest.id,manifestSha]);
  await client.query('COMMIT');
  return {backupId:manifest.id,manifestSha,tableCount:manifest.tables.length,rowCount:manifest.tables.reduce((sum,t)=>sum+t.count,0),recoveryRequired:true as const};
 }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}
 finally{try{await client.query('SELECT pg_advisory_unlock(734918238412976::bigint)');}finally{client.release();await handle.destroy();}}
}
