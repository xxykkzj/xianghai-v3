import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { fromKysely } from 'pg-boss';
import type { FastifyRequest } from 'fastify';
import { ApprovalBackfillResponseSchema, type CreateApprovalBackfill } from '@hms/contracts';
import type { EncryptedApprovalPayload } from '@hms/domain/server';
import { approvalQueueOptions, legacyApprovalQueue, scopedApprovalQueue, type Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { asJson } from './inventory-common.js';
import { approvalWrite, loadApprovalPayload, requireApprovals, type ApprovalDatabase } from './approval-common.js';
import { acceptApprovalEvent, processApprovalInbox } from './approval-processing.js';
export async function backfillResponse(db:ApprovalDatabase,runtime:Runtime,id:string){const row=await db.selectFrom('approval_backfill').selectAll().where('id','=',id).where('scope_id','=',requireApprovals(runtime).scopeId).executeTakeFirst();if(!row)throw new ApiFailure(404,'NOT_FOUND');return ApprovalBackfillResponseSchema.parse({backfill:{id:row.id,from:row.from_at.toISOString(),to:row.to_at.toISOString(),state:row.state,scanned:row.scanned_count,accepted:row.received_count,safeCode:row.safe_error_code,createdAt:row.created_at.toISOString(),completedAt:row.completed_at?.toISOString()??null}});}
export async function createBackfill(runtime:Runtime,request:FastifyRequest,input:CreateApprovalBackfill){return approvalWrite(runtime,request,'approval.backfill.created',input,'approval.backfill.manage',async(db,actorId)=>{
 const scope=requireApprovals(runtime).scopeId,templates=await db.selectFrom('approval_mapping').select('template_id').where('scope_id','=',scope).where('enabled','=',true).orderBy('template_id').limit(100).execute();if(!templates.length)throw new ApiFailure(409,'APPROVAL_TEMPLATE_IGNORED');const id=randomUUID();
 await db.insertInto('approval_backfill').values({id,scope_id:scope,actor_id:actorId,from_at:input.from,to_at:input.to,template_ids:templates.map(t=>t.template_id)}).execute();if(!await runtime.boss.send(runtime.approvalQueue,{backfillId:id},{db:fromKysely(db)}))throw new Error('APPROVAL_ENQUEUE_FAILED');return{status:202,body:asJson(await backfillResponse(db,runtime,id))};
});}
export async function processApprovalBackfill(runtime:Runtime,id:string):Promise<void>{
 const config=requireApprovals(runtime),connection=await runtime.pool.connect();let locked=false;
 try{
  locked=(await connection.query<{locked:boolean}>('SELECT pg_try_advisory_lock(hashtextextended($1,7)) AS locked',[id])).rows[0]?.locked===true;if(!locked)return;
  for(let pages=0;pages<1000;pages++){
   const row=await runtime.db.selectFrom('approval_backfill').selectAll().where('id','=',id).where('scope_id','=',config.scopeId).executeTakeFirst();if(!row||row.state==='COMPLETED')return;
   const templateId=row.template_ids[row.template_index];if(!templateId)throw new Error('APPROVAL_BACKFILL_TEMPLATE_INVALID');
   const mapping=await runtime.db.selectFrom('approval_mapping').select('enabled').where('scope_id','=',config.scopeId).where('template_id','=',templateId).executeTakeFirst();
   if(!mapping?.enabled){const nextIndex=row.template_index+1,complete=nextIndex>=row.template_ids.length;await runtime.db.updateTable('approval_backfill').set({template_index:nextIndex,cursor_encrypted:null,state:complete?'COMPLETED':'RUNNING',completed_at:complete?sql`clock_timestamp()`:null,safe_error_code:null,version:row.version+1,updated_at:sql`clock_timestamp()`}).where('id','=',id).where('version','=',row.version).execute();if(complete)return;continue;}
   await runtime.db.updateTable('approval_backfill').set({state:'RUNNING',safe_error_code:null,updated_at:sql`clock_timestamp()`}).where('id','=',id).execute();
   const context={scopeId:config.scopeId,inboxId:id,revisionId:id,kind:'CORRECTION' as const};let cursor:string|null=null;
   if(row.cursor_encrypted){const value=config.vault.decrypt(row.cursor_encrypted as unknown as EncryptedApprovalPayload,context);if(typeof value!=='object'||value===null||!('cursor'in value)||typeof value.cursor!=='string')throw new Error('APPROVAL_CURSOR_INVALID');cursor=value.cursor;}
   const page=await config.provider.listInstances({scopeId:config.scopeId,templateId,from:row.from_at.toISOString(),to:row.to_at.toISOString(),cursor});
   if(!Array.isArray(page.instanceIds)||page.instanceIds.length>100||page.instanceIds.some(value=>typeof value!=='string'||!value.length||value.length>200)||(page.nextCursor!==null&&(typeof page.nextCursor!=='string'||!page.nextCursor.length||page.nextCursor.length>2000||page.nextCursor===cursor)))throw new Error('APPROVAL_PAGE_INVALID');
   const ids=[...new Set(page.instanceIds)];for(const instanceId of ids){const transportId='backfill:'+createHash('sha256').update(JSON.stringify([id,row.template_index,cursor,instanceId])).digest('hex');await acceptApprovalEvent(runtime,{scopeId:config.scopeId,eventId:transportId,messageId:transportId,instanceId,templateId,action:'OTHER',occurredAt:new Date().toISOString(),raw:{syntheticBackfillReference:id}},{reopenIgnored:true});}
   const nextIndex=page.nextCursor===null?row.template_index+1:row.template_index,complete=nextIndex>=row.template_ids.length;
   // Advance only after every instance receipt from this page committed successfully.
   await runtime.db.updateTable('approval_backfill').set({template_index:nextIndex,cursor_encrypted:page.nextCursor===null?null:asJson(config.vault.encrypt({cursor:page.nextCursor},context)),scanned_count:row.scanned_count+ids.length,received_count:row.received_count+ids.length,state:complete?'COMPLETED':'RUNNING',completed_at:complete?sql`clock_timestamp()`:null,version:row.version+1,updated_at:sql`clock_timestamp()`}).where('id','=',id).where('version','=',row.version).execute();if(complete)return;
  }
  // Bound one worker turn; persist the cursor and requeue the original backfill identity.
  await runtime.boss.send(runtime.approvalQueue,{backfillId:id});
 }catch{
  await runtime.db.updateTable('approval_backfill').set({state:'FAILED',safe_error_code:'APPROVAL_DETAILS_UNAVAILABLE',updated_at:sql`clock_timestamp()`}).where('id','=',id).where('scope_id','=',config.scopeId).where('state','!=','COMPLETED').execute();throw new Error('APPROVAL_BACKFILL_RETRY');
 }finally{try{if(locked)await connection.query('SELECT pg_advisory_unlock(hashtextextended($1,7))',[id]);}finally{connection.release();}}
}
export async function backfillApprovalTotals(runtime: Runtime) {
 const { scopeId } = requireApprovals(runtime);
 let cursor: string | undefined;
 for (;;) {
  const after = cursor;
  const ids: string[] = await runtime.db.transaction().execute(async db => {
   let query = db.selectFrom('approval_inbox as i').select(['i.id','i.scope_id'])
    .where('i.scope_id', '=', scopeId).where('i.effective_total', 'is', null)
    .where('i.normalized_revision_id', 'is not', null);
   if (after) query = query.where('i.id', '>', after);
   const rows = await query.select(sql<string>`coalesce((
    select d.payload_revision_id from approval_correction_draft d
    join approval_mapping m on m.id=i.mapping_id and m.enabled and m.version=d.mapping_version
    where d.inbox_id=i.id and d.inbox_version=i.version and d.source_revision_id=i.source_revision_id
     and d.mapping_version=i.mapping_version and d.consumed_at is null and d.version > 1
    order by d.updated_at desc,d.id desc limit 1
   ),i.normalized_revision_id)`.as('revisionId')).orderBy('i.id').limit(50).forUpdate().execute();
   for (const row of rows) {
    let total: number;
    try {
     total = (await loadApprovalPayload(db, runtime, row, row.revisionId)).rows.length;
    } catch (error) {
     if (!(error instanceof ApiFailure) || error.code !== 'APPROVAL_DETAILS_UNAVAILABLE') throw error;
     // 无法解密的修订保留未知人数，下次启动可用恢复后的密钥重试。
     continue;
    }
    await db.updateTable('approval_inbox').set({effective_total: total}).where('id', '=', row.id).execute();
   }
   return rows.map(row => row.id);
  });
  if (ids.length < 50) return;
  cursor = ids.at(-1);
 }
}

type ApprovalJob = { inboxId?: string; phase?: string; backfillId?: string };
export async function startApprovalWorker(runtime: Runtime) {
 if (!runtime.approvals) return;
 const { scopeId } = runtime.approvals;
 if (runtime.approvalQueue === scopedApprovalQueue(scopeId)) {
  // 旧版共用队列里的任务按持久记录分流，不能用当前应用的凭据处理别的范围。
  await runtime.boss.createQueue(legacyApprovalQueue, approvalQueueOptions);
  await runtime.boss.work<ApprovalJob, void>(legacyApprovalQueue, { transactional: false }, async jobs => {
   for (const { data } of jobs) {
    const owner = data.backfillId
     ? await runtime.db.selectFrom('approval_backfill').select('scope_id').where('id', '=', data.backfillId).executeTakeFirst()
     : data.inboxId && await runtime.db.selectFrom('approval_inbox').select('scope_id').where('id', '=', data.inboxId).executeTakeFirst();
    if (!owner) continue;
    const queue = scopedApprovalQueue(owner.scope_id);
    await runtime.boss.createQueue(queue, approvalQueueOptions);
    if (!await runtime.boss.send(queue, data)) throw new Error('APPROVAL_ENQUEUE_FAILED');
   }
  });
  // 切回时队列记录可能已经过期。补拉游标和会话锁保证重复唤醒不会重复处理。
  const unfinished = await runtime.db.selectFrom('approval_backfill').select('id')
   .where('scope_id', '=', scopeId).where('state', 'in', ['PENDING', 'RUNNING']).execute();
  for (const { id } of unfinished) {
   if (!await runtime.boss.send(runtime.approvalQueue, { backfillId: id })) throw new Error('APPROVAL_ENQUEUE_FAILED');
  }
 }
 await runtime.boss.work<ApprovalJob,void>(
  runtime.approvalQueue, { transactional:false, pollingIntervalSeconds:0.5 }, async jobs => {
   for (const {data: {inboxId, phase, backfillId}} of jobs) {
    if (backfillId) await processApprovalBackfill(runtime, backfillId);
    // 升级前排队的推荐任务不能触发重新拉取。
    else if (inboxId && (phase === undefined || phase === 'FETCH' || phase === 'PARSE')) {
     await processApprovalInbox(runtime, inboxId, phase);
    }
   }
  });
}
