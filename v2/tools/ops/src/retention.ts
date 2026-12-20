import { createHmac, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
const resources=['inventory_import_batch','plan_asset','team_roster_import_batch','reservation_draft','outbox'] as const;
type Resource=typeof resources[number];
interface Entry {table:Resource;id:string;fingerprint:string;rowCount:number;state:string|null}
interface Manifest {version:1;entries:Entry[];receiptKeys:Array<{actorId:string;operation:string;key:string;fingerprint:string}>}
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
function fingerprint(key:Uint8Array,value:string){if(key.byteLength!==32)throw new Error('RETENTION_KEY_REQUIRED');return createHmac('sha256',key).update('hms.retention.v1\0').update(value).digest('hex');}
async function administrator(client:PoolClient,actorId:string){
 if(!uuid.test(actorId))throw new Error('RETENTION_ACTOR_REQUIRED');
 const result=await client.query("SELECT s.id FROM staff s JOIN staff_role r ON r.staff_id=s.id WHERE s.id=$1 AND s.status='ACTIVE' AND r.role='ADMIN' FOR UPDATE OF s",[actorId]);
 if(result.rowCount!==1)throw new Error('RETENTION_FORBIDDEN');
}
async function collect(client:PoolClient,cutoff:Date,key:Uint8Array):Promise<Manifest>{
 const predicates:Record<Resource,string>={
  inventory_import_batch:'retired_at IS NULL AND expires_at<=$1',
  plan_asset:'created_at<=$1 AND NOT EXISTS(SELECT 1 FROM floor f WHERE f.plan_asset_id=t.id)',
  team_roster_import_batch:'retired_at IS NULL AND expires_at<=$1',
  reservation_draft:"retired_at IS NULL AND updated_at<=$1 AND NOT EXISTS(SELECT 1 FROM team_roster_import_batch b WHERE b.draft_id=t.id AND b.retired_at IS NULL AND b.expires_at>$1)",
  outbox:"state IN ('SENT','SKIPPED') AND completed_at<=$1 AND NOT payload ? 'retired' AND NOT EXISTS(SELECT 1 FROM stay_rule_failure f WHERE f.id=t.id AND (f.resolved_at IS NULL OR f.resolved_at>$1)) AND NOT EXISTS(SELECT 1 FROM notification_delivery d WHERE d.outbox_id=t.id AND d.phase<>'COMPLETE')",
 };
 const entries:Entry[]=[];
 for(const table of resources){
  const result=await client.query<{id:string;value:string;count:number;state:string|null}>(`SELECT id,to_jsonb(t)::text AS value,CASE WHEN '${table}'='team_roster_import_batch' THEN coalesce((to_jsonb(t)->>'row_count')::integer,0) WHEN '${table}'='inventory_import_batch' THEN jsonb_array_length(coalesce(to_jsonb(t)->'normalized_rows','[]'::jsonb)) ELSE 1 END AS count,to_jsonb(t)->>'state' AS state FROM ${table} t WHERE ${predicates[table]} ORDER BY id LIMIT 1001`,[cutoff]);
  if(result.rows.length>1000)throw new Error('RETENTION_BATCH_TOO_LARGE');
  entries.push(...result.rows.map(row=>({table,id:row.id,fingerprint:fingerprint(key,row.value),rowCount:row.count,state:row.state})));
 }
 const ids=entries.filter(e=>e.table!=='outbox'&&e.table!=='plan_asset').map(e=>e.id);
 const receipts=ids.length?await client.query<{actor_id:string;operation:string;key:string;value:string}>("SELECT actor_id,operation,key,to_jsonb(i)::text AS value FROM idempotency i WHERE status_code<400 AND (response->>'batchId'=ANY($1::text[]) OR response->'draft'->>'id'=ANY($1::text[])) ORDER BY actor_id,operation,key LIMIT 5001",[ids]):{rows:[]};
 if(receipts.rows.length>5000)throw new Error('RETENTION_BATCH_TOO_LARGE');
 return {version:1,entries,receiptKeys:receipts.rows.map(row=>({actorId:row.actor_id,operation:row.operation,key:row.key,fingerprint:fingerprint(key,row.value)}))};
}
/** Preview persists only safe IDs/counts and keyed fingerprints; it never deletes or returns payloads. */
export async function previewRetention(pool:Pool,actorId:string,cutoff:Date,key:Uint8Array,now=new Date()){
 if(!Number.isFinite(cutoff.getTime())||cutoff.getTime()>now.getTime())throw new Error('RETENTION_CUTOFF_INVALID');
 const client=await pool.connect();try{
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');await administrator(client,actorId);
  const manifest=await collect(client,cutoff,key),id=randomUUID(),snapshot=fingerprint(key,JSON.stringify({actorId,cutoff:cutoff.toISOString(),manifest}));
  await client.query("INSERT INTO retention_run(id,actor_id,snapshot,cutoff,manifest,state) VALUES($1,$2,$3,$4,$5,'PREVIEW')",[id,actorId,snapshot,cutoff,JSON.stringify(manifest)]);
  await client.query("INSERT INTO audit_event(actor_id,action,entity_type,entity_id,before_after,request_id) VALUES($1,'retention.previewed','retention_run',$2,$3,$2)",[actorId,id,JSON.stringify({counts:manifest.entries.map(e=>({kind:e.table,id:e.id,count:e.rowCount})),receiptCount:manifest.receiptKeys.length})]);await client.query('COMMIT');
  return {id,snapshot,cutoff:cutoff.toISOString(),counts:resources.map(table=>({kind:table,count:manifest.entries.filter(e=>e.table===table).length})),receiptCount:manifest.receiptKeys.length,automaticDeletionEnabled:false as const};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}
export async function applyRetention(pool:Pool,actorId:string,input:{id:string;snapshot:string;confirmed:true},key:Uint8Array){
 if(!uuid.test(input.id)||input.confirmed!==true||!/^[a-f0-9]{64}$/u.test(input.snapshot))throw new Error('RETENTION_CONFIRMATION_REQUIRED');
 const client=await pool.connect();try{
  await client.query('BEGIN');await administrator(client,actorId);
  const found=await client.query<{actor_id:string;snapshot:string;cutoff:Date;manifest:Manifest;state:string}>('SELECT actor_id,snapshot,cutoff,manifest,state FROM retention_run WHERE id=$1 FOR UPDATE',[input.id]);const run=found.rows[0];
  if(!run||run.actor_id!==actorId||run.snapshot!==input.snapshot)throw new Error('RETENTION_CONFIRMATION_REQUIRED');
  if(run.state==='COMPLETED'){await client.query('COMMIT');return {id:input.id,state:'COMPLETED' as const,replayed:true};}
  // Explicit maintenance command fails immediately if active work holds any resource;
  // it never waits while holding partial locks against a front-desk transaction.
  await client.query('LOCK TABLE inventory_import_batch,plan_asset,floor,team_roster_import_batch,reservation_draft,idempotency,outbox,stay_rule_failure,notification_delivery IN ACCESS EXCLUSIVE MODE NOWAIT');
  const current=await collect(client,run.cutoff,key);
  if(fingerprint(key,JSON.stringify({actorId,cutoff:run.cutoff.toISOString(),manifest:current}))!==input.snapshot)throw new Error('RETENTION_SNAPSHOT_STALE');
  await client.query("SELECT set_config('hms.retention_run',$1,true)",[input.id]);
  const tombstone={code:'RETAINED_DATA_EXPIRED',message:'这份过期资料已按保存策略清理，操作记录仍保留，请重新建立新的草稿或预检。',requestId:input.id};
  for(const entry of current.entries){
   if(entry.table==='plan_asset'){await client.query('DELETE FROM plan_asset WHERE id=$1',[entry.id]);continue;}
   if(entry.table==='outbox'){await client.query("UPDATE outbox SET payload=jsonb_build_object('retired',true,'retentionRunId',$2::text) WHERE id=$1",[entry.id,input.id]);continue;}
   if(entry.table==='inventory_import_batch')await client.query("UPDATE inventory_import_batch SET retired_at=now(),retention_run_id=$2,normalized_rows='[]',expected_versions='[]',preview=jsonb_build_object('retired',true,'rowCount',$3::integer),imported_response=CASE WHEN state='IMPORTED' THEN $4::jsonb ELSE NULL END WHERE id=$1",[entry.id,input.id,entry.rowCount,JSON.stringify(tombstone)]);
   if(entry.table==='team_roster_import_batch')await client.query("UPDATE team_roster_import_batch SET retired_at=now(),retention_run_id=$2,payload_encrypted=NULL,imported_response=CASE WHEN state='IMPORTED' THEN $3::jsonb ELSE NULL END WHERE id=$1",[entry.id,input.id,JSON.stringify(tombstone)]);
   if(entry.table==='reservation_draft')await client.query('UPDATE reservation_draft SET retired_at=now(),retention_run_id=$2,payload_encrypted=NULL WHERE id=$1',[entry.id,input.id]);
  }
  for(const receipt of current.receiptKeys)await client.query('UPDATE idempotency SET response=$4,status_code=410 WHERE actor_id=$1 AND operation=$2 AND key=$3',[receipt.actorId,receipt.operation,receipt.key,JSON.stringify(tombstone)]);
  await client.query("INSERT INTO audit_event(actor_id,action,entity_type,entity_id,before_after,request_id) VALUES($1,'retention.completed','retention_run',$2,$3,$2)",[actorId,input.id,JSON.stringify({resourceCount:current.entries.length,receiptCount:current.receiptKeys.length,automaticDeletionEnabled:false})]);
  await client.query("UPDATE retention_run SET state='COMPLETED',completed_at=now() WHERE id=$1",[input.id]);await client.query('COMMIT');return {id:input.id,state:'COMPLETED' as const,replayed:false};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}
