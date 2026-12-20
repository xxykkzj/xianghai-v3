import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { PoolClient } from 'pg';
import { afterAll, expect, inject, it } from 'vitest';
import { createDatabase } from '../../src/index.js';
const handle=createDatabase(inject('databaseUrl'));afterAll(()=>handle.destroy());
async function isolated(run:(c:PoolClient)=>Promise<void>){const c=await handle.pool.connect();try{await c.query('BEGIN');await run(c);}finally{await c.query('ROLLBACK');c.release();}}
async function fixture(c:PoolClient){const id=randomUUID(),staff=randomUUID();await c.query("INSERT INTO staff(id,name) VALUES($1,'合成失效通知员工')",[staff]);await c.query("INSERT INTO outbox(id,topic,payload) VALUES($1,'synthetic','{}')",[id]);await c.query("INSERT INTO notification_delivery(outbox_id,topic,phase,recipient_staff_ids,frozen_at) VALUES($1,'CHECK_IN','READY',$2,clock_timestamp())",[id,[staff]]);return{id,staff};}
it('[NTF-01][NTF-02] unavailable identity can persist an INVALID target without fabricating a provider identity',()=>isolated(async c=>{
 const f=await fixture(c);await c.query("INSERT INTO notification_recipient(outbox_id,staff_id,identity_id,user_id,outcome,safe_code) VALUES($1,$2,NULL,NULL,'INVALID','RECIPIENT_IDENTITY_UNAVAILABLE')",[f.id,f.staff]);await c.query('SET CONSTRAINTS ALL IMMEDIATE');
 expect((await c.query('SELECT identity_id,user_id,outcome FROM notification_recipient WHERE outbox_id=$1',[f.id])).rows).toEqual([{identity_id:null,user_id:null,outcome:'INVALID'}]);
}));
it.each(['UNSENT','ACCEPTED','SUCCEEDED','FAILED','UNKNOWN'])('[NTF-02] absent identity cannot masquerade as %s delivery',outcome=>isolated(async c=>{
 const f=await fixture(c);await expect(c.query('INSERT INTO notification_recipient(outbox_id,staff_id,identity_id,user_id,outcome,task_id) VALUES($1,$2,NULL,NULL,$3,$4)',[f.id,f.staff,outcome,outcome==='ACCEPTED'?'synthetic-task':null])).rejects.toMatchObject({code:'23514'});
}));
it('[NTF-01] identity snapshots remain paired, immutable and FK-bound after nullable invalid-target support',()=>isolated(async c=>{
 const f=await fixture(c);await c.query('SAVEPOINT attempt');await expect(c.query("INSERT INTO notification_recipient(outbox_id,staff_id,identity_id,user_id,outcome) VALUES($1,$2,NULL,'synthetic-user','INVALID')",[f.id,f.staff])).rejects.toMatchObject({code:'23514'});await c.query('ROLLBACK TO SAVEPOINT attempt');
 await c.query("INSERT INTO notification_recipient(outbox_id,staff_id,identity_id,user_id,outcome) VALUES($1,$2,NULL,NULL,'FORBIDDEN')",[f.id,f.staff]);await c.query('SET CONSTRAINTS ALL IMMEDIATE');await c.query('SAVEPOINT mutation');
 await expect(c.query("UPDATE notification_recipient SET identity_id=$2,user_id='synthetic-new' WHERE outbox_id=$1",[f.id,randomUUID()])).rejects.toThrow('NOTIFICATION_RECIPIENT_IMMUTABLE');await c.query('ROLLBACK TO SAVEPOINT mutation');
 await expect(c.query("UPDATE notification_recipient SET task_id='synthetic-task' WHERE outbox_id=$1",[f.id])).rejects.toMatchObject({code:'23514'});
}));

it('[NTF-01] a present provider identity still must match its employee and cannot be cleared',()=>isolated(async c=>{
 const f=await fixture(c),other=randomUUID(),identity=randomUUID();await c.query("INSERT INTO staff(id,name) VALUES($1,'合成另一员工')",[other]);await c.query("INSERT INTO dingtalk_identity(id,staff_id,corp_id,user_id) VALUES($1,$2,'synthetic-guard','synthetic-guard-user')",[identity,other]);await c.query('SAVEPOINT attempt');
 await expect(c.query("INSERT INTO notification_recipient(outbox_id,staff_id,identity_id,user_id,outcome) VALUES($1,$2,$3,'synthetic-guard-user','FORBIDDEN')",[f.id,f.staff,identity])).rejects.toMatchObject({code:'23503'});await c.query('ROLLBACK TO SAVEPOINT attempt');
 const ownIdentity=randomUUID();await c.query("INSERT INTO dingtalk_identity(id,staff_id,corp_id,user_id) VALUES($1,$2,'synthetic-guard','synthetic-own-user')",[ownIdentity,f.staff]);await c.query("INSERT INTO notification_recipient(outbox_id,staff_id,identity_id,user_id,outcome) VALUES($1,$2,$3,'synthetic-own-user','FORBIDDEN')",[f.id,f.staff,ownIdentity]);await c.query('SET CONSTRAINTS ALL IMMEDIATE');
 await expect(c.query('UPDATE notification_recipient SET identity_id=NULL,user_id=NULL WHERE outbox_id=$1',[f.id])).rejects.toThrow('NOTIFICATION_RECIPIENT_IMMUTABLE');
}));

it('[NTF-01][NTF-02] upgrading the exact 0014 recipient table preserves successful and failed snapshots',()=>isolated(async c=>{
 const source=await readFile(new URL('../../migrations/0014_notifications.sql',import.meta.url),'utf8');
 const oldTable=source.match(/CREATE TABLE notification_recipient \([\s\S]*?\n\);/)?.[0];expect(oldTable).toBeDefined();if(!oldTable)throw new Error('MISSING_0014_TABLE');
 const schema=`synthetic_upgrade_${randomUUID().replaceAll('-','')}`;await c.query(`CREATE SCHEMA "${schema}"`);await c.query(`SET LOCAL search_path TO "${schema}",public`);await c.query(oldTable);
 await c.query('CREATE TRIGGER notification_recipient_history BEFORE UPDATE OR DELETE ON notification_recipient FOR EACH ROW EXECUTE FUNCTION public.preserve_notification_history()');
 const snapshots=[];
 for(const outcome of ['SUCCEEDED','FAILED'] as const){
  const id=randomUUID(),staff=randomUUID(),identity=randomUUID(),user=`synthetic-${randomUUID()}`;
  await c.query("INSERT INTO public.staff(id,name) VALUES($1,'合成迁移通知员工')",[staff]);await c.query("INSERT INTO public.dingtalk_identity(id,staff_id,corp_id,user_id) VALUES($1,$2,'synthetic-upgrade',$3)",[identity,staff,user]);
  await c.query("INSERT INTO public.outbox(id,topic,payload) VALUES($1,'synthetic','{}')",[id]);await c.query("INSERT INTO public.notification_delivery(outbox_id,topic) VALUES($1,'CHECK_IN')",[id]);
  await c.query('INSERT INTO notification_recipient(outbox_id,staff_id,identity_id,user_id,outcome,task_id,read,safe_code) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[id,staff,identity,user,outcome,'synthetic-task',outcome==='SUCCEEDED'?false:null,outcome==='FAILED'?'SYNTHETIC_FAILURE':null]);
  snapshots.push({outbox_id:id,staff_id:staff,identity_id:identity,user_id:user,outcome});
 }
 const before=(await c.query('SELECT * FROM notification_recipient ORDER BY outbox_id')).rows;
 await c.query(await readFile(new URL('../../migrations/0016_notification_recipient_isolation.sql',import.meta.url),'utf8'));
 expect((await c.query('SELECT * FROM notification_recipient ORDER BY outbox_id')).rows).toEqual(before);
 await c.query('SAVEPOINT mutation');await expect(c.query("UPDATE notification_recipient SET outcome='FAILED' WHERE outcome='SUCCEEDED'")).rejects.toThrow('NOTIFICATION_RECIPIENT_IMMUTABLE');await c.query('ROLLBACK TO SAVEPOINT mutation');
 await expect(c.query('UPDATE notification_recipient SET identity_id=NULL,user_id=NULL WHERE outbox_id=$1',[snapshots[1]!.outbox_id])).rejects.toThrow('NOTIFICATION_RECIPIENT_IMMUTABLE');
}));
