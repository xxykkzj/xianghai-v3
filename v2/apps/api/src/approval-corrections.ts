import { sql } from 'kysely';
import { ApprovalCorrectionResponseSchema, type CreateApprovalCorrection, type SaveApprovalCorrection, type CreateReservationFromApproval } from '@hms/contracts';
import { resolveApprovalCorrection, toSafeApprovalProjection } from '@hms/domain/server';
import type { FastifyRequest } from 'fastify';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { asJson, requireVersion } from './inventory-common.js';
import { approvalWrite, lockApproval, loadApprovalPayload, saveApprovalRevision, queueApproval, type ApprovalDatabase, type ApprovalTransaction, type Inbox } from './approval-common.js';
import { approvalResponse } from './approval-read.js';
import { createOrderFromApprovalPayload } from './approval-processing.js';
async function currentMapping(db:ApprovalDatabase,inbox:Inbox){if(!inbox.mapping_id||!inbox.mapping_version)throw new ApiFailure(409,'APPROVAL_DRAFT_STALE');const mapping=await db.selectFrom('approval_mapping').select(['version','enabled']).where('id','=',inbox.mapping_id).forShare().executeTakeFirst();if(!mapping?.enabled||mapping.version!==inbox.mapping_version)throw new ApiFailure(409,'APPROVAL_DRAFT_STALE');}
export async function correctionResponse(db:ApprovalDatabase,runtime:Runtime,id:string,actorId:string){
 const draft=await db.selectFrom('approval_correction_draft').selectAll().where('id','=',id).where('actor_id','=',actorId).executeTakeFirst();if(!draft)throw new ApiFailure(404,'NOT_FOUND');
 const inbox=await db.selectFrom('approval_inbox').selectAll().where('id','=',draft.inbox_id).where('scope_id','=',runtime.approvals?.scopeId??'').executeTakeFirst();if(!inbox)throw new ApiFailure(404,'NOT_FOUND');const payload=await loadApprovalPayload(db,runtime,inbox,draft.payload_revision_id);
 const mapping=await db.selectFrom('approval_mapping').select(['enabled','version']).where('scope_id','=',inbox.scope_id).where('template_id','=',inbox.template_id).executeTakeFirst();
 return ApprovalCorrectionResponseSchema.parse({draft:{id:draft.id,version:draft.version,inboxId:draft.inbox_id,inboxVersion:draft.inbox_version,sourceRevisionId:draft.source_revision_id,mappingVersion:draft.mapping_version,payload:toSafeApprovalProjection(payload)},issues:payload.issues,canCreate:mapping?.enabled===true&&mapping.version===draft.mapping_version&&payload.canCreate&&inbox.processing_state==='NEEDS_ACTION'&&!draft.consumed_at&&inbox.reservation_id===null&&inbox.source_state==='AGREED'&&inbox.version===draft.inbox_version});
}
function editable(inbox:Inbox){if(inbox.reservation_id)throw new ApiFailure(409,'APPROVAL_ALREADY_CREATED');if(inbox.revoked_at)throw new ApiFailure(409,'APPROVAL_REVOKED');if(inbox.source_state!=='AGREED'||inbox.processing_state!=='NEEDS_ACTION'||!inbox.source_revision_id||!inbox.normalized_revision_id||!inbox.mapping_version)throw new ApiFailure(409,'APPROVAL_DETAILS_UNAVAILABLE');}
export async function createCorrection(runtime:Runtime,request:FastifyRequest,inboxId:string,input:CreateApprovalCorrection){
 return approvalWrite(runtime,request,`approval.correction.created:${input.draftId}`,input,'approvals.manage',async(db,actorId,captureBefore)=>{
  const inbox=await lockApproval(db,runtime,inboxId,input.expectedInboxVersion);editable(inbox);await currentMapping(db,inbox);await captureBefore();
  const old=await db.selectFrom('approval_correction_draft').selectAll().where('id','=',input.draftId).executeTakeFirst();
  if(old){if(old.actor_id!==actorId||old.inbox_id!==inboxId||old.inbox_version!==inbox.version)throw new ApiFailure(409,'APPROVAL_DRAFT_STALE');return{status:200,body:asJson(await correctionResponse(db,runtime,old.id,actorId))};}
  const payload=await loadApprovalPayload(db,runtime,inbox,inbox.normalized_revision_id!);const revision=await saveApprovalRevision(db,runtime,inbox,'CORRECTION',payload,{actorId,mappingVersion:inbox.mapping_version,normalized:payload});
  await db.insertInto('approval_correction_draft').values({id:input.draftId,actor_id:actorId,inbox_id:inboxId,inbox_version:inbox.version,source_revision_id:inbox.source_revision_id!,mapping_version:inbox.mapping_version!,payload_revision_id:revision}).execute();return{status:201,body:asJson(await correctionResponse(db,runtime,input.draftId,actorId))};
 });
}
async function editableDraft(db:ApprovalTransaction,runtime:Runtime,id:string,actorId:string,inboxVersion:number,draftVersion:number,requiredInboxId?:string){
 const found=await db.selectFrom('approval_correction_draft').select('inbox_id').where('id','=',id).where('actor_id','=',actorId).executeTakeFirst();if(!found)throw new ApiFailure(404,'NOT_FOUND');if(requiredInboxId!==undefined&&found.inbox_id!==requiredInboxId)throw new ApiFailure(409,'APPROVAL_DRAFT_STALE');
 const inbox=await lockApproval(db,runtime,found.inbox_id,inboxVersion);editable(inbox);await currentMapping(db,inbox);
 const draft=await db.selectFrom('approval_correction_draft').selectAll().where('id','=',id).where('actor_id','=',actorId).forUpdate().executeTakeFirstOrThrow();requireVersion(draft.version,draftVersion);
 if(draft.consumed_at||draft.inbox_version!==inbox.version||draft.source_revision_id!==inbox.source_revision_id||draft.mapping_version!==inbox.mapping_version)throw new ApiFailure(409,'APPROVAL_DRAFT_STALE');return{inbox,draft};
}
export async function saveCorrection(runtime:Runtime,request:FastifyRequest,id:string,input:SaveApprovalCorrection){return approvalWrite(runtime,request,`approval.correction.saved:${id}`,input,'approvals.manage',async(db,actorId,captureBefore)=>{
 const {inbox,draft}=await editableDraft(db,runtime,id,actorId,input.expectedInboxVersion,input.expectedDraftVersion);await captureBefore();
 const payload=resolveApprovalCorrection(input.payload,await loadApprovalPayload(db,runtime,inbox,draft.payload_revision_id));const revision=await saveApprovalRevision(db,runtime,inbox,'CORRECTION',payload,{actorId,mappingVersion:inbox.mapping_version,normalized:payload});
 await db.updateTable('approval_correction_draft').set({payload_revision_id:revision,version:draft.version+1,updated_at:sql`clock_timestamp()`}).where('id','=',id).execute();return{status:200,body:asJson(await correctionResponse(db,runtime,id,actorId))};
});}
export async function createFromCorrection(runtime:Runtime,request:FastifyRequest,id:string,input:CreateReservationFromApproval){return approvalWrite(runtime,request,`approval.reservation.created:${id}`,input,'approvals.manage',async(db,actorId,captureBefore)=>{
 const existing=await lockApproval(db,runtime,id);await captureBefore();if(existing.reservation_id)return{status:200,body:asJson(await approvalResponse(db,runtime,id))};
 const {inbox,draft}=await editableDraft(db,runtime,input.draftId,actorId,input.expectedInboxVersion,input.draftVersion,id);if(inbox.id!==id)throw new ApiFailure(409,'APPROVAL_DRAFT_STALE');
 const payload=await loadApprovalPayload(db,runtime,inbox,draft.payload_revision_id);if(!payload.canCreate)throw new ApiFailure(409,'APPROVAL_CORRECTION_REQUIRED');
 await createOrderFromApprovalPayload(db,runtime,inbox,payload,actorId,request.id);await db.updateTable('approval_correction_draft').set({consumed_at:sql`clock_timestamp()`}).where('id','=',draft.id).execute();await queueApproval(db,runtime,id,'RECOMMEND');return{status:201,body:asJson(await approvalResponse(db,runtime,id))};
});}
