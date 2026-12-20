import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { sql } from 'kysely';
import { afterAll,expect,inject,it } from 'vitest';
import { createDatabase } from '@hms/db';
const handle=createDatabase(inject('databaseUrl'));afterAll(()=>handle.destroy());
it('IDC-03 M8 identity snapshot upgrade backfills only consistent history and enforces write-once HMAC',async()=>{
 const source=await readFile(new URL('../../../../packages/db/migrations/0026_blacklist_management.sql',import.meta.url),'utf8');
 const exactUpgrade=source.slice(source.indexOf('-- Preserve the original roster identity'),source.indexOf('CREATE TABLE blacklist_import_batch'));
 expect(exactUpgrade).toContain('CREATE TRIGGER preserve_member_document_hmac');
 await handle.db.transaction().execute(async db=>{
  const schema='synthetic_blacklist_'+randomUUID().replaceAll('-','');await sql`create schema ${sql.id(schema)}`.execute(db);await sql`set local search_path to ${sql.id(schema)},public`.execute(db);
  await sql`create table reservation_member(id uuid primary key,person_id uuid not null,document_type_snapshot text,document_masked_snapshot text)`.execute(db);
  await sql`create table person_identity(person_id uuid primary key,doc_type text,masked text,number_hmac text)`.execute(db);
  const person=randomUUID(),valid=randomUUID(),wrongType=randomUUID(),wrongMask=randomUUID(),missing=randomUUID(),absent=randomUUID(),fingerprint='a'.repeat(43);
  await sql`insert into person_identity values(${person},'PASSPORT','AB****12',${fingerprint})`.execute(db);
  await sql`insert into reservation_member values(${valid},${person},'PASSPORT','AB****12'),(${wrongType},${person},'TAIWAN_PERMIT','AB****12'),(${wrongMask},${person},'PASSPORT','CD****34'),(${missing},${person},null,null),(${absent},${randomUUID()},'PASSPORT','AB****12')`.execute(db);
  await sql.raw(exactUpgrade).execute(db);
  const rows=await db.selectFrom('reservation_member').select(['id','document_hmac_snapshot']).execute();expect(rows.find(r=>r.id===valid)?.document_hmac_snapshot).toBe(fingerprint);expect(rows.filter(r=>r.id!==valid).every(r=>r.document_hmac_snapshot===null)).toBe(true);
  await db.updateTable('reservation_member').set({document_hmac_snapshot:'b'.repeat(43)}).where('id','=',missing).execute();
  for(const value of [null,'c'.repeat(43)]){await sql`savepoint immutable_attempt`.execute(db);await expect(db.updateTable('reservation_member').set({document_hmac_snapshot:value}).where('id','=',missing).execute()).rejects.toMatchObject({code:'23514',message:'MEMBER_DOCUMENT_SNAPSHOT_IMMUTABLE'});await sql`rollback to savepoint immutable_attempt`.execute(db);}
  expect((await db.selectFrom('reservation_member').select('document_hmac_snapshot').where('id','=',missing).executeTakeFirstOrThrow()).document_hmac_snapshot).toBe('b'.repeat(43));
  await sql`drop schema ${sql.id(schema)} cascade`.execute(db);
 });
});
