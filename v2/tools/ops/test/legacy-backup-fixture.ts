/** Independent writer for the authenticated v1 backup format, kept to test reading old backups. */
import { createCipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';
import type { EncryptedIdentity } from '@hms/domain/server';
import { protectedProbes } from '../src/protected-probes.js';
import type { LegacyManifest } from '../src/backup-manifest.js';
import type { BackupKeys, PgRunner } from '../src/backup.js';
import type { PersonalDataConfig } from '../../../apps/api/src/personal-data.js';
export async function legacyBackupFixture(pool:Pool,connectionString:string,directory:string,keys:BackupKeys,personal:PersonalDataConfig,runner:PgRunner){
 const client=await pool.connect(),id=randomUUID(),derive=(purpose:string)=>createHmac('sha256',keys.keys[keys.activeVersion]!).update(`hms.ops.backup.v1:${purpose}`).digest();
 try{
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const snapshot=(await client.query<{snapshot:string}>('SELECT pg_export_snapshot() AS snapshot')).rows[0]!.snapshot;
  const names=(await client.query<{schema:string;table:string}>("SELECT n.nspname AS schema,c.relname AS table FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','m0_jobs') AND c.relkind='r' ORDER BY n.nspname,c.relname")).rows;
  const tables:LegacyManifest['tables']=[];for(const name of names){const quote=(v:string)=>'"'+v.replaceAll('"','""')+'"';const values=await client.query<{value:string}>(`SELECT to_jsonb(t)::text AS value FROM ${quote(name.schema)}.${quote(name.table)} t`);const rows=values.rows.map(row=>createHmac('sha256',derive('rows')).update(name.schema+'\0'+name.table+'\0'+row.value).digest('hex')).sort();tables.push({...name,rows,count:rows.length});}
  const identities=(await client.query<{person_id:string;doc_type:string;number_encrypted:EncryptedIdentity;number_hmac:string}>("SELECT person_id::text,doc_type,number_encrypted,number_hmac FROM person_identity UNION ALL SELECT 'blacklist:'||id::text,document_type,number_encrypted,number_hmac FROM blacklist_entry WHERE number_encrypted IS NOT NULL")).rows;
  const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',derive('archive'),nonce);cipher.setAAD(Buffer.from(id));const process=runner('pg_dump',['--format=custom','--no-owner','--no-acl',`--snapshot=${snapshot}`],connectionString);process.stdin.end();const archive=join(directory,`${id}.bin`);
  await Promise.all([pipeline(process.stdout,cipher,createWriteStream(archive,{flags:'wx',mode:0o600})),process.done]);const hash=createHash('sha256');for await(const chunk of createReadStream(archive))hash.update(chunk as Buffer);const archiveSha=hash.digest('hex');
  const manifest:LegacyManifest={version:1,id,createdAt:new Date().toISOString(),sourcePurpose:'test',sourceMarkerHash:(await client.query<{token_hash:string}>('SELECT token_hash FROM environment_marker')).rows[0]!.token_hash,tables,identityProbes:identities.map(row=>({personId:row.person_id,documentType:row.doc_type,encrypted:row.number_encrypted,fingerprint:row.number_hmac})),protectedProbes:await protectedProbes(client,personal),archiveSha,nonce:nonce.toString('base64url'),tag:cipher.getAuthTag().toString('base64url')};
  const outerNonce=randomBytes(12),outer=createCipheriv('aes-256-gcm',derive('manifest'),outerNonce);outer.setAAD(Buffer.from(id));const ciphertext=Buffer.concat([outer.update(JSON.stringify(manifest)),outer.final()]);await writeFile(join(directory,`${id}.json`),JSON.stringify({version:1,id,keyVersion:keys.activeVersion,nonce:outerNonce.toString('base64url'),tag:outer.getAuthTag().toString('base64url'),ciphertext:ciphertext.toString('base64url')}),{flag:'wx',mode:0o600});await client.query('COMMIT');return {id,archiveSha,rowCount:tables.reduce((sum,t)=>sum+t.count,0)};
 }finally{await client.query('ROLLBACK').catch(()=>undefined);client.release();}
}
