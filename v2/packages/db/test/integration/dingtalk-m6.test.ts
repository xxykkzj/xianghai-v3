import { randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { createDatabase } from '../../src/index.js';
const handle=createDatabase(inject('databaseUrl'));afterAll(()=>handle.destroy());
const hash=()=>randomBytes(32).toString('hex');
async function isolated(run:(client:PoolClient)=>Promise<void>){const client=await handle.pool.connect();try{await client.query('BEGIN');await run(client);}finally{await client.query('ROLLBACK');client.release();}}
const envelope={algorithm:'AES-256-GCM',keyVersion:'test',nonce:'a'.repeat(16),ciphertext:'dGVzdA',tag:'a'.repeat(22)};
async function staff(c:PoolClient){const id=randomUUID();await c.query("INSERT INTO staff(id,name) VALUES($1,'合成钉钉员工')",[id]);return id;}
async function inbox(c:PoolClient){const id=randomUUID(),scope=randomUUID(),instance=randomUUID();await c.query("INSERT INTO approval_inbox(id,scope_id,instance_id,template_id) VALUES($1,$2,$3,'synthetic-template')",[id,scope,instance]);return{id,scope,instance};}
async function outbox(c:PoolClient){const id=randomUUID();await c.query("INSERT INTO outbox(id,topic,payload) VALUES($1,'synthetic', '{}')",[id]);return id;}
describe('IAM APR NTF M6 durable database boundaries',()=>{
 it('IAM-01 corporate identity cannot be rebound or duplicated',()=>isolated(async c=>{
  const a=await staff(c),b=await staff(c),id=randomUUID();await c.query("INSERT INTO dingtalk_identity(id,corp_id,user_id,staff_id) VALUES($1,'synthetic-corp','synthetic-user',$2)",[id,a]);
  await c.query('SAVEPOINT attempt');await expect(c.query('UPDATE dingtalk_identity SET staff_id=$2 WHERE id=$1',[id,b])).rejects.toThrow('DINGTALK_IDENTITY_IMMUTABLE');await c.query('ROLLBACK TO SAVEPOINT attempt');
  await expect(c.query("INSERT INTO dingtalk_identity(id,corp_id,user_id,staff_id) VALUES($1,'synthetic-corp','synthetic-user',$2)",[randomUUID(),b])).rejects.toMatchObject({code:'23505'});
 }));
 it('IAM-01 N1 successful attempt must belong to its persisted session employee',()=>isolated(async c=>{
  const a=await staff(c),b=await staff(c),challenge=randomUUID(),session=randomUUID();
  await c.query("INSERT INTO dingtalk_login_challenge(id,scope_id,flow,state_hash,browser_hash,expires_at) VALUES($1,'test','H5_SILENT',$2,$3,clock_timestamp()+interval '1 hour')",[challenge,hash(),hash()]);
  await c.query("INSERT INTO session(id,token_hash,csrf_hash,staff_id,expires_at) VALUES($1,$2,$3,$4,clock_timestamp()+interval '1 hour')",[session,hash(),hash(),b]);
  await expect(c.query("INSERT INTO dingtalk_login_attempt(id,challenge_id,code_hmac,state,staff_id,session_id,completed_at) VALUES($1,$2,$3,'SUCCEEDED',$4,$5,clock_timestamp())",[randomUUID(),challenge,hash(),a,session])).rejects.toThrow('DINGTALK_ATTEMPT_SESSION_MISMATCH');
 }));
 it('APR-01 APR-08 transport events and business instance dedupe are independent',()=>isolated(async c=>{
  const f=await inbox(c),event=randomUUID();await c.query("INSERT INTO approval_event(id,scope_id,event_id,message_id,inbox_id,action,occurred_at,safe_error_code) VALUES($1,$2,$3,'m',$4,'AGREE',clock_timestamp(),'APPROVAL_DETAILS_UNAVAILABLE'),($5,$2,$6,'m2',$4,'REVOKE',clock_timestamp(),'APPROVAL_DETAILS_UNAVAILABLE')",[randomUUID(),f.scope,event,f.id,randomUUID(),randomUUID()]);
  expect((await c.query('SELECT count(*) FROM approval_event WHERE inbox_id=$1',[f.id])).rows[0]?.count).toBe('2');await c.query('SAVEPOINT attempt');
  await expect(c.query("INSERT INTO approval_event(id,scope_id,event_id,message_id,inbox_id,action,occurred_at,safe_error_code) VALUES($1,$2,$3,'m3',$4,'AGREE',clock_timestamp(),'APPROVAL_DETAILS_UNAVAILABLE')",[randomUUID(),f.scope,event,f.id])).rejects.toMatchObject({code:'23505'});await c.query('ROLLBACK TO SAVEPOINT attempt');
  await expect(c.query("INSERT INTO approval_inbox(id,scope_id,instance_id,template_id) VALUES($1,$2,$3,'t')",[randomUUID(),f.scope,f.instance])).rejects.toMatchObject({code:'23505'});
 }));
 it('APR-04 IDC-04 raw plaintext cannot be persisted and encrypted revision is immutable',()=>isolated(async c=>{
  const f=await inbox(c),id=randomUUID();await c.query('SAVEPOINT attempt');await expect(c.query("INSERT INTO approval_payload_revision(id,inbox_id,kind,version,payload_encrypted) VALUES($1,$2,'RAW',1,$3)",[id,f.id,{document:'synthetic plaintext'}])).rejects.toMatchObject({code:'23514'});await c.query('ROLLBACK TO SAVEPOINT attempt');
  await c.query("INSERT INTO approval_payload_revision(id,inbox_id,kind,version,payload_encrypted) VALUES($1,$2,'RAW',1,$3)",[id,f.id,envelope]);await expect(c.query("UPDATE approval_payload_revision SET content_hmac=$2 WHERE id=$1",[id,hash()])).rejects.toThrow('APPROVAL_HISTORY_IMMUTABLE');
 }));
 it('APR-07 revocation tombstone cannot be cleared by later agree',()=>isolated(async c=>{
  const f=await inbox(c);await c.query("UPDATE approval_inbox SET source_state='REVOKED',processing_state='REVOKED',revoked_at=clock_timestamp() WHERE id=$1",[f.id]);
  await expect(c.query("UPDATE approval_inbox SET source_state='AGREED',processing_state='RECEIVED',revoked_at=NULL WHERE id=$1",[f.id])).rejects.toThrow('APPROVAL_REVOCATION_IMMUTABLE');
 }));
 it('APR-01 APR-07 created reservation cannot be cleared or swapped',()=>isolated(async c=>{
  const f=await inbox(c),id=randomUUID();await c.query("INSERT INTO reservation(id,reference,source,mode,during,created_by) VALUES($1,$2,'DINGTALK','PERSON','[2026-10-03,2026-10-04)',NULL)",[id,'synthetic-'+id]);await c.query("UPDATE approval_inbox SET reservation_id=$2,processing_state='CREATED' WHERE id=$1",[f.id,id]);
  await expect(c.query("UPDATE approval_inbox SET reservation_id=NULL,processing_state='RECEIVED' WHERE id=$1",[f.id])).rejects.toThrow('APPROVAL_RESERVATION_IMMUTABLE');
 }));
 it('APR-04 revision belonging to another inbox cannot be selected as the source',()=>isolated(async c=>{
  const a=await inbox(c),b=await inbox(c),id=randomUUID();await c.query("INSERT INTO approval_payload_revision(id,inbox_id,kind,version,payload_encrypted) VALUES($1,$2,'RAW',1,$3)",[id,a.id,envelope]);
  await expect(c.query('UPDATE approval_inbox SET source_revision_id=$2 WHERE id=$1',[b.id,id])).rejects.toMatchObject({code:'23503'});
 }));
 it('NTF-01 NTF-02 uncertain send and explicit skip are distinct from confirmed delivery',()=>isolated(async c=>{
  const id=await outbox(c);await c.query("UPDATE outbox SET state='UNKNOWN' WHERE id=$1",[id]);await c.query("UPDATE outbox SET state='SKIPPED',completed_at=clock_timestamp() WHERE id=$1",[id]);expect((await c.query('SELECT state,completed_at FROM outbox WHERE id=$1',[id])).rows[0]).toEqual({state:'SKIPPED',completed_at:expect.any(Date)});
 }));
 it('NTF-01 frozen delivery content cannot drift on template updates',()=>isolated(async c=>{
  const id=await outbox(c);await c.query("INSERT INTO notification_delivery(outbox_id,topic,phase,scope_id,agent_id,template_version,rendered_text,frozen_at) VALUES($1,'CHECK_IN','READY','synthetic','app',1,'合成通知',clock_timestamp())",[id]);
  await expect(c.query("UPDATE notification_delivery SET rendered_text='另一条通知' WHERE outbox_id=$1",[id])).rejects.toThrow('NOTIFICATION_SNAPSHOT_IMMUTABLE');
 }));
});

describe('M6 immutable cross-resource facts and notification coverage',()=>{
 it('IAM-01 N1 consumed challenge and completed failed attempt cannot be reused',()=>isolated(async c=>{
  const challenge=randomUUID(),attempt=randomUUID();await c.query("INSERT INTO dingtalk_login_challenge(id,scope_id,flow,state_hash,browser_hash,expires_at,consumed_at) VALUES($1,'test','PC_OAUTH',$2,$3,clock_timestamp()+interval '1 hour',clock_timestamp())",[challenge,hash(),hash()]);
  await c.query("INSERT INTO dingtalk_login_attempt(id,challenge_id,code_hmac,state,failure_code,completed_at) VALUES($1,$2,$3,'FAILED','DINGTALK_CODE_INVALID',clock_timestamp())",[attempt,challenge,hash()]);
  await c.query('SAVEPOINT mutation');await expect(c.query('UPDATE dingtalk_login_challenge SET consumed_at=NULL WHERE id=$1',[challenge])).rejects.toThrow('DINGTALK_CHALLENGE_IMMUTABLE');await c.query('ROLLBACK TO SAVEPOINT mutation');
  await expect(c.query("UPDATE dingtalk_login_attempt SET state='PENDING',failure_code=NULL,completed_at=NULL WHERE id=$1",[attempt])).rejects.toThrow('DINGTALK_ATTEMPT_IMMUTABLE');
 }));
 it('APR-04 correction cannot borrow another employee protected revision',()=>isolated(async c=>{
  const f=await inbox(c),a=await staff(c),b=await staff(c),raw=randomUUID(),correction=randomUUID();
  await c.query("INSERT INTO approval_payload_revision(id,inbox_id,kind,version,payload_encrypted,actor_id) VALUES($1,$2,'RAW',1,$3,NULL),($4,$2,'CORRECTION',2,$3,$5)",[raw,f.id,envelope,correction,a]);
  await expect(c.query('INSERT INTO approval_correction_draft(id,actor_id,inbox_id,inbox_version,source_revision_id,mapping_version,payload_revision_id) VALUES($1,$2,$3,1,$4,1,$5)',[randomUUID(),b,f.id,raw,correction])).rejects.toThrow('APPROVAL_DRAFT_REVISION_MISMATCH');
 }));
 it('APR-07 created source revocation preserves reservation and forbids order source replacement',()=>isolated(async c=>{
  const f=await inbox(c),reservation=randomUUID();await c.query("INSERT INTO reservation(id,reference,source,mode,during) VALUES($1,$2,'DINGTALK','PERSON','[2026-10-03,2026-10-04)')",[reservation,'synthetic-'+reservation]);
  await c.query("UPDATE approval_inbox SET reservation_id=$2,processing_state='CREATED',source_state='REVOKED',revoked_at=clock_timestamp() WHERE id=$1",[f.id,reservation]);await c.query('SET CONSTRAINTS ALL IMMEDIATE');
  expect((await c.query('SELECT reservation_id,processing_state FROM approval_inbox WHERE id=$1',[f.id])).rows[0]).toEqual({reservation_id:reservation,processing_state:'CREATED'});
  await expect(c.query("UPDATE reservation SET source='FRONT_DESK' WHERE id=$1",[reservation])).rejects.toThrow('APPROVAL_RESERVATION_MISMATCH');
 }));
 it('NTF-01 frozen targets require exact same-transaction recipient coverage',()=>isolated(async c=>{
  const event=await outbox(c),employee=await staff(c),identity=randomUUID();await c.query("INSERT INTO dingtalk_identity(id,corp_id,user_id,staff_id) VALUES($1,'synthetic','synthetic-user',$2)",[identity,employee]);
  await c.query("INSERT INTO notification_delivery(outbox_id,topic,phase,recipient_staff_ids,frozen_at) VALUES($1,'CHECK_IN','READY',$2,clock_timestamp())",[event,[employee]]);await c.query('SAVEPOINT validation');
  await expect(c.query('SET CONSTRAINTS ALL IMMEDIATE')).rejects.toThrow('NOTIFICATION_TARGET_MISMATCH');await c.query('ROLLBACK TO SAVEPOINT validation');
  await c.query("INSERT INTO notification_recipient(outbox_id,staff_id,identity_id,user_id) VALUES($1,$2,$3,'synthetic-user')",[event,employee,identity]);await c.query('SET CONSTRAINTS ALL IMMEDIATE');
 }));
 it('NTF-02 successful recipient cannot be changed to failed to resend it',()=>isolated(async c=>{
  const event=await outbox(c),employee=await staff(c),identity=randomUUID();await c.query("INSERT INTO dingtalk_identity(id,corp_id,user_id,staff_id) VALUES($1,'synthetic','user',$2)",[identity,employee]);await c.query("INSERT INTO notification_delivery(outbox_id,topic,phase,recipient_staff_ids,frozen_at) VALUES($1,'CHECK_IN','READY',$2,clock_timestamp())",[event,[employee]]);
  await c.query("INSERT INTO notification_recipient(outbox_id,staff_id,identity_id,user_id,outcome,task_id,read) VALUES($1,$2,$3,'user','SUCCEEDED','task',false)",[event,employee,identity]);await c.query('SET CONSTRAINTS ALL IMMEDIATE');
  await expect(c.query("UPDATE notification_recipient SET outcome='FAILED',read=NULL WHERE outbox_id=$1",[event])).rejects.toThrow('NOTIFICATION_RECIPIENT_IMMUTABLE');
 }));
 it('NTF-02 attempt cannot send a recipient outside its frozen target set',()=>isolated(async c=>{
  const event=await outbox(c);await c.query("INSERT INTO notification_delivery(outbox_id,topic,phase,frozen_at) VALUES($1,'CHECK_IN','READY',clock_timestamp())",[event]);
  await c.query("INSERT INTO notification_attempt(id,outbox_id,attempt_no,phase,recipient_staff_ids,outcome,safe_code) VALUES($1,$2,1,'SUBMIT',$3,'REJECTED','SYNTHETIC_FAILURE')",[randomUUID(),event,[randomUUID()]]);
  await expect(c.query('SET CONSTRAINTS ALL IMMEDIATE')).rejects.toThrow('NOTIFICATION_ATTEMPT_TARGET_MISMATCH');
 }));
});

describe('M6 two-connection business identity contention',()=>{
 it('IAM-01 concurrent first identity creation retains one employee mapping',async()=>{
  const scope=randomUUID(),a=await handle.pool.connect(),b=await handle.pool.connect();
  try{
   await a.query('BEGIN');await b.query('BEGIN');await a.query("SET LOCAL lock_timeout='5s'");await b.query("SET LOCAL lock_timeout='5s'");
   const sa=await staff(a),sb=await staff(b);await a.query("INSERT INTO dingtalk_identity(id,corp_id,user_id,staff_id) VALUES($1,$2,'same-synthetic-user',$3)",[randomUUID(),scope,sa]);
   const second=b.query("INSERT INTO dingtalk_identity(id,corp_id,user_id,staff_id) VALUES($1,$2,'same-synthetic-user',$3)",[randomUUID(),scope,sb]).then(()=>({ok:true,code:null}),(error:unknown)=>({ok:false,code:typeof error==='object'&&error!==null&&'code'in error?error.code:null}));
   await a.query('COMMIT');expect(await second).toEqual({ok:false,code:'23505'});await b.query('ROLLBACK');
   expect((await handle.pool.query('SELECT staff_id FROM dingtalk_identity WHERE corp_id=$1',[scope])).rows).toEqual([{staff_id:sa}]);
   expect((await handle.pool.query('SELECT id FROM staff WHERE id=$1',[sb])).rowCount).toBe(0);
  }finally{await a.query('ROLLBACK');await b.query('ROLLBACK');a.release();b.release();}
 });
 it('APR-07 a revoked inbox cannot be resurrected by a stale concurrent creator',async()=>{
  const setup=await handle.pool.connect();let f:Awaited<ReturnType<typeof inbox>>;
  try{await setup.query('BEGIN');f=await inbox(setup);await setup.query('COMMIT');}finally{setup.release();}
  const a=await handle.pool.connect(),b=await handle.pool.connect();
  try{
   await a.query('BEGIN');await b.query('BEGIN');await b.query("SET LOCAL lock_timeout='5s'");
   const reservation=randomUUID();await b.query("INSERT INTO reservation(id,reference,source,mode,during) VALUES($1,$2,'DINGTALK','PERSON','[2026-10-03,2026-10-04)')",[reservation,'synthetic-'+reservation]);
   await a.query("UPDATE approval_inbox SET source_state='REVOKED',processing_state='REVOKED',revoked_at=clock_timestamp() WHERE id=$1",[f!.id]);
   const creation=b.query("UPDATE approval_inbox SET reservation_id=$2,processing_state='CREATED',source_state='AGREED',revoked_at=NULL WHERE id=$1",[f!.id,reservation]).then(()=>({ok:true,message:null}),(error:unknown)=>({ok:false,message:error instanceof Error?error.message:null}));
   await a.query('COMMIT');expect(await creation).toEqual({ok:false,message:'APPROVAL_REVOCATION_IMMUTABLE'});await b.query('ROLLBACK');
   expect((await handle.pool.query('SELECT id FROM reservation WHERE id=$1',[reservation])).rowCount).toBe(0);
  }finally{await a.query('ROLLBACK');await b.query('ROLLBACK');a.release();b.release();}
 });
});

it('APR-04 IDC-04 first-write identity metadata permits HMAC and mask but not plaintext extras',()=>isolated(async c=>{
 const f=await inbox(c),id=randomUUID(),metadata={rowId:randomUUID(),type:'PASSPORT',hmac:randomBytes(32).toString('base64url'),masked:'[已隐藏]'};
 await c.query('SAVEPOINT value');await expect(c.query("INSERT INTO approval_payload_revision(id,inbox_id,kind,version,payload_encrypted,identity_fingerprints) VALUES($1,$2,'RAW',1,$3,$4)",[id,f.id,envelope,JSON.stringify([{...metadata,number:'SYNTHETIC-PRIVATE'}])])).rejects.toMatchObject({code:'23514'});await c.query('ROLLBACK TO SAVEPOINT value');
 await c.query("INSERT INTO approval_payload_revision(id,inbox_id,kind,version,payload_encrypted,identity_fingerprints) VALUES($1,$2,'RAW',1,$3,$4)",[id,f.id,envelope,JSON.stringify([metadata])]);await c.query('SET CONSTRAINTS ALL IMMEDIATE');
 expect((await c.query('SELECT identity_fingerprints FROM approval_payload_revision WHERE id=$1',[id])).rows[0]?.identity_fingerprints).toEqual([metadata]);
}));
