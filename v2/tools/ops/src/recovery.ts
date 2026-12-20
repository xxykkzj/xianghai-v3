import { createHmac, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { markerDigest, verifyMigrations } from '@hms/db';
import { assertActualDatabase, inspectDatabaseUrl } from '@hms/db/safety';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
interface Binding {backupId:string;manifestSha:string}
interface Context extends Binding {connectionString:string;purpose:'test'|'uat';markerToken:string;actorId:string;key:Uint8Array;migrationsDir?:string}
function digest(key:Uint8Array,value:unknown){if(key.byteLength!==32)throw new Error('RECOVERY_KEY_REQUIRED');return createHmac('sha256',key).update('hms.recovery-confirmation.v1\0').update(JSON.stringify(value)).digest('hex');}
async function inspect(client:PoolClient,context:Context){
 const address=inspectDatabaseUrl(context.connectionString,context.purpose);if(!address.database.includes('_restore_'))throw new Error('RESTORE_TARGET_REQUIRED');
 await assertActualDatabase(client,address.database,context.purpose);
 if(!uuid.test(context.backupId)||!uuid.test(context.actorId)||!/^[a-f0-9]{64}$/u.test(context.manifestSha))throw new Error('RECOVERY_BINDING_INVALID');
 const marker=(await client.query<{purpose:string;token_hash:string;recovery_required:boolean;recovery_backup_id:string|null;recovery_manifest_sha:string|null}>('SELECT purpose,token_hash,recovery_required,recovery_backup_id,recovery_manifest_sha FROM environment_marker WHERE singleton FOR UPDATE')).rows[0];
 if(!marker||marker.purpose!==context.purpose.toUpperCase()||marker.token_hash!==markerDigest(context.markerToken)||marker.recovery_backup_id!==context.backupId||marker.recovery_manifest_sha!==context.manifestSha)throw new Error('RECOVERY_BINDING_INVALID');
 const actor=await client.query("SELECT s.id FROM staff s JOIN staff_role r ON r.staff_id=s.id WHERE s.id=$1 AND s.status='ACTIVE' AND r.role='ADMIN' FOR UPDATE OF s",[context.actorId]);if(actor.rowCount!==1)throw new Error('RECOVERY_FORBIDDEN');
 // Even non-provider pending jobs may enqueue external work. Nothing is silently
 // replayed or marked successful; an unresolved restored queue keeps the guard closed.
 const pending=await client.query<{kind:string;id:string;state:string;version:string}>(`SELECT 'outbox' AS kind,id::text,state,to_jsonb(o)::text AS version FROM outbox o WHERE state NOT IN ('SENT','SKIPPED')
 UNION ALL SELECT 'notification',outbox_id::text,phase,to_jsonb(d)::text FROM notification_delivery d WHERE phase<>'COMPLETE'
 UNION ALL SELECT 'device',id::text,state,to_jsonb(c)::text FROM device_command c WHERE state IN ('PENDING','CLAIMED','UNKNOWN') OR business_state IN ('PENDING','REQUIRES_RECONCILIATION')
 UNION ALL SELECT 'approval',id::text,state,to_jsonb(b)::text FROM approval_backfill b WHERE state IN ('PENDING','RUNNING')
 UNION ALL SELECT 'approval_inbox',id::text,processing_state,to_jsonb(i)::text FROM approval_inbox i WHERE processing_state IN ('RECEIVED','PROCESSING','NEEDS_ACTION')
 UNION ALL SELECT 'job',id::text,state::text,to_jsonb(j)::text FROM m0_jobs.job j WHERE state IN ('created','retry','active') ORDER BY kind,id,state,version LIMIT 10001`);
 if(pending.rows.length>10000)throw new Error('RECOVERY_SET_TOO_LARGE');
 const snapshot=digest(context.key,{backupId:context.backupId,manifestSha:context.manifestSha,actorId:context.actorId,required:marker.recovery_required,pending:pending.rows});
 return {snapshot,recoveryRequired:marker.recovery_required,blocked:pending.rows.length>0,pending:pending.rows.map(({kind,id,state})=>({kind,id,state}))};
}
export async function previewRecovery(pool:Pool,context:Context){
 await verifyMigrations(pool,context.migrationsDir);const client=await pool.connect();try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');const value=await inspect(client,context);await client.query('COMMIT');return {...value,backupId:context.backupId,manifestSha:context.manifestSha};}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}
export async function resumeRecovery(pool:Pool,context:Context,confirmation:{snapshot:string;confirmed:true}){
 if(confirmation.confirmed!==true||!/^[a-f0-9]{64}$/u.test(confirmation.snapshot))throw new Error('RECOVERY_CONFIRMATION_REQUIRED');
 await verifyMigrations(pool,context.migrationsDir);const client=await pool.connect();try{
  await client.query('BEGIN');
  await client.query('LOCK TABLE outbox,notification_delivery,device_command,approval_backfill,approval_inbox,m0_jobs.job IN SHARE MODE NOWAIT');
  const current=await inspect(client,context);if(current.snapshot!==confirmation.snapshot)throw new Error('RECOVERY_SNAPSHOT_STALE');if(current.blocked)throw new Error('RECOVERY_EXTERNAL_RECONCILIATION_REQUIRED');
  if(!current.recoveryRequired)throw new Error('RECOVERY_ALREADY_RELEASED');
  const id=randomUUID();await client.query("INSERT INTO audit_event(id,actor_id,action,entity_type,entity_id,before_after,request_id) VALUES($1,$2,'operations.recovery.reconciled','backup',$3,$4,$5)",[id,context.actorId,context.backupId,JSON.stringify({backupId:context.backupId,manifestSha:context.manifestSha,snapshot:current.snapshot,pendingCount:0,decision:'NO_UNRESOLVED_EXTERNAL_EFFECTS'}),id]);
  await client.query('UPDATE environment_marker SET recovery_required=false WHERE singleton');await client.query('COMMIT');return {recoveryRequired:false as const,ordinaryStartupAllowed:false as const,auditId:id};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}
