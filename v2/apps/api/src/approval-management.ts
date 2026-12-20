import type { JsonValue } from '@hms/db';
import { sql } from 'kysely';
import type { FastifyRequest } from 'fastify';
import { ApprovalMappingSchema, ApprovalMappingResponseSchema, ApprovalMappingsResponseSchema, ApprovalOperationReceiptSchema, capabilitiesForRoles, type ApprovalClosure, type ApprovalIgnore, type ApprovalRetry, type SaveApprovalMapping, type Capability } from '@hms/contracts';
import { redactSensitiveText } from '@hms/domain';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { authenticate } from './authentication.js';
import { asJson, requireVersion } from './inventory-common.js';
import { approvalWrite, lockApproval, queueApproval, requireApprovals, lockApprovalTemplate, isTemplateFiltered } from './approval-common.js';
import { approvalResponse, canChangeClosure } from './approval-read.js';
export async function retryApproval(runtime:Runtime,request:FastifyRequest,id:string,input:ApprovalRetry){return approvalWrite(runtime,request,`approval.retry:${id}`,input,'approvals.manage',async(db,_actorId,captureBefore)=>{
 const row=await lockApproval(db,runtime,id,input.expectedVersion);
 if(row.closed_at)throw new ApiFailure(409,'APPROVAL_DETAILS_UNAVAILABLE');
 const mapping=await db.selectFrom('approval_mapping').select('enabled').where('scope_id','=',row.scope_id).where('template_id','=',row.template_id).forShare().executeTakeFirst();if(!mapping?.enabled||await isTemplateFiltered(db,row))throw new ApiFailure(409,'APPROVAL_TEMPLATE_IGNORED');await captureBefore();if(row.reservation_id||row.revoked_at)throw new ApiFailure(409,row.reservation_id?'APPROVAL_ALREADY_CREATED':'APPROVAL_REVOKED');
 await db.updateTable('approval_inbox').set({processing_state:'RECEIVED',claim_token:null,lease_until:null,version:row.version+1,updated_at:sql`clock_timestamp()`}).where('id','=',id).execute();await queueApproval(db,runtime,id,input.phase);return{status:202,body:asJson(await approvalResponse(db,runtime,id))};
});}
export async function ignoreApproval(runtime:Runtime,request:FastifyRequest,id:string,input:ApprovalIgnore){return approvalWrite(runtime,request,`approval.ignored:${id}`,input,'approvals.manage',async(db,actorId,captureBefore)=>{
 const row=await lockApproval(db,runtime,id,input.expectedVersion);
 if(row.closed_at)throw new ApiFailure(409,'APPROVAL_DETAILS_UNAVAILABLE');
 const mapping=await db.selectFrom('approval_mapping').select(['id','version','enabled']).where('scope_id','=',row.scope_id).where('template_id','=',row.template_id).forShare().executeTakeFirst();if(!mapping?.enabled||await isTemplateFiltered(db,row))throw new ApiFailure(409,'APPROVAL_TEMPLATE_IGNORED');await captureBefore();if(row.reservation_id||row.revoked_at)throw new ApiFailure(409,row.reservation_id?'APPROVAL_ALREADY_CREATED':'APPROVAL_REVOKED');
 await db.updateTable('approval_inbox').set({mapping_id:mapping.id,mapping_version:mapping.version,processing_state:'IGNORED',claim_token:null,lease_until:null,version:row.version+1,updated_at:sql`clock_timestamp()`}).where('id','=',id).execute();
 await db.insertInto('audit_event').values({actor_id:actorId,action:'approval.ignore.reason',entity_type:'approval_inbox',entity_id:id,before_after:{reason:redactSensitiveText(input.reason)},request_id:request.id}).execute();return{status:200,body:asJson(await approvalResponse(db,runtime,id))};
});}
export async function setApprovalClosure(runtime:Runtime, request:FastifyRequest, id:string, input:ApprovalClosure) {
 const operation = input.closed ? 'approval.closed' : 'approval.reopened';
 return approvalWrite(runtime,request,`${operation}:${id}`,input,'approvals.manage',async(db,_actorId,captureBefore)=>{
  const inbox = await lockApproval(db,runtime,id,input.expectedVersion);
  if (inbox.revoked_at) throw new ApiFailure(409,'APPROVAL_REVOKED');
  if (!canChangeClosure(inbox) || !!inbox.closed_at === input.closed) throw new ApiFailure(409,'APPROVAL_DETAILS_UNAVAILABLE');
  await captureBefore();
  await db.updateTable('approval_inbox').set({
   closed_at:input.closed ? sql`clock_timestamp()` : null,
   version:inbox.version+1,updated_at:sql`clock_timestamp()`,
  }).where('id','=',id).execute();
  return {status:200,body:asJson(await approvalResponse(db,runtime,id))};
 },input.note?.trim());
}
export async function approvalMappings(runtime:Runtime){const rows=await runtime.db.selectFrom('approval_mapping').selectAll().where('scope_id','=',requireApprovals(runtime).scopeId).orderBy('template_id').limit(100).execute();return ApprovalMappingsResponseSchema.parse({mappings:rows.map(row=>ApprovalMappingSchema.parse({...row.mapping as object,id:row.id,version:row.version}))});}
export async function saveApprovalMapping(runtime:Runtime,request:FastifyRequest,id:string,input:SaveApprovalMapping){return approvalWrite(runtime,request,`approval.mapping.saved:${id}`,input,'approval.mappings.manage',async(db,actorId,captureBefore)=>{
 const scope=requireApprovals(runtime).scopeId;const identity=await db.selectFrom('approval_mapping').select(['scope_id','template_id']).where('id','=',id).executeTakeFirst();if(identity&&identity.scope_id!==scope)throw new ApiFailure(404,'NOT_FOUND');if(identity&&identity.template_id!==input.mapping.templateId)throw new ApiFailure(409,'APPROVAL_DRAFT_STALE');await lockApprovalTemplate(db,scope,input.mapping.templateId);
 const old=await db.selectFrom('approval_mapping').selectAll().where('id','=',id).forUpdate().executeTakeFirst();
 if(old){if(old.scope_id!==scope)throw new ApiFailure(404,'NOT_FOUND');requireVersion(old.version,input.expectedVersion);if(old.template_id!==input.mapping.templateId)throw new ApiFailure(409,'APPROVAL_DRAFT_STALE');}
 else if(input.expectedVersion!==0)throw new ApiFailure(409,'STALE_VERSION');
 await captureBefore();
 const duplicate=await db.selectFrom('approval_mapping').select('id').where('scope_id','=',scope).where('template_id','=',input.mapping.templateId).executeTakeFirst();if(duplicate&&duplicate.id!==id)throw new ApiFailure(409,'APPROVAL_FIELD_AMBIGUOUS');
 const data={mapping:asJson(input.mapping),enabled:input.mapping.enabled,updated_by:actorId};const row=old?await db.updateTable('approval_mapping').set({...data,version:old.version+1,updated_at:sql`clock_timestamp()`}).where('id','=',id).returningAll().executeTakeFirstOrThrow():await db.insertInto('approval_mapping').values({id,scope_id:scope,template_id:input.mapping.templateId,created_by:actorId,...data}).returningAll().executeTakeFirstOrThrow();
 return{status:200,body:asJson(ApprovalMappingResponseSchema.parse({mapping:{...input.mapping,id:row.id,version:row.version}}))};
});}
function receiptCapability(operation:string):Capability{return operation.startsWith('approval.mapping.')?'approval.mappings.manage':operation.startsWith('approval.backfill.')?'approval.backfill.manage':'approvals.manage';}
function receiptBody(body: JsonValue) {
 if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
 const approval = body.approval;
 if (!approval || typeof approval !== 'object' || Array.isArray(approval) || !Array.isArray(approval.allowedActions)) return body;
 // 历史回执保留原数据，停止向前台提供已下线的操作。
 const allowedActions = approval.allowedActions.filter(action => action !== 'CREATE' && action !== 'RECOMMEND');
 return { ...body, approval: { ...approval, allowedActions } };
}
export async function approvalReceipt(runtime:Runtime,request:FastifyRequest,key:string){if(!request.actor)throw new ApiFailure(401,'AUTH_REQUIRED');const id=request.actor.id;return runtime.db.transaction().execute(async db=>{
 await db.selectFrom('staff').select('id').where('id','=',id).forShare().execute();const actor=await authenticate(db,request);const caps=capabilitiesForRoles(actor.roles);if(!caps.includes('approvals.read'))throw new ApiFailure(403,'FORBIDDEN');
 const row=await db.selectFrom('idempotency').select(['operation','status_code','response']).where('actor_id','=',id).where('key','=',key).where('operation','like','approval.%').executeTakeFirst();if(!row)return{state:'NOT_FOUND' as const};if(!caps.includes(receiptCapability(row.operation)))throw new ApiFailure(403,'FORBIDDEN');return ApprovalOperationReceiptSchema.parse({state:'COMPLETED',status:row.status_code,body:receiptBody(row.response)});
});}
