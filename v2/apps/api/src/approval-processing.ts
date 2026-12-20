import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { ApprovalMappingInputSchema, type ApprovalIssue } from '@hms/contracts';
import { ProviderApprovalEventSchema, ProviderApprovalFormSchema, ProviderApprovalTableValueSchema, type ApprovalRowIdentity, type ProtectedApprovalPayload, type ProviderApprovalEvent, type ProviderApprovalForm } from '@hms/contracts/server';
import { ApprovalDomainError, approvalIssue, reduceApprovalFacts, generateAllocationProposal } from '@hms/domain';
import { parseApprovalPayload, toReservationPayload, safeApprovalLink, type EncryptedApprovalPayload } from '@hms/domain/server';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { createApprovalReservation } from './reservation-orders.js';
import { allocationContext } from './reservation-allocation.js';
import { approvalAttempt, approvalJson, ignoreApprovalTemplate, isTemplateFiltered, lockApprovalAndTemplate, lockApprovalTemplate, notifyApproval, queueApproval, requireApprovals, saveApprovalRevision, type ApprovalTransaction, type Inbox } from './approval-common.js';
import { persistedIssues } from './approval-read.js';
function sourceFacts(inbox:Inbox,action:ProviderApprovalEvent['action'],occurredAt:string,authority:'EVENT'|'INSTANCE'='EVENT'){return reduceApprovalFacts({processingState:inbox.processing_state,source:{state:inbox.source_state,revokedAt:inbox.revoked_at?.toISOString()??null},reservationId:inbox.reservation_id},{action,occurredAt},authority);}
export async function acceptApprovalEvent(runtime:Runtime,input:ProviderApprovalEvent,options:{reopenIgnored?:boolean}={}):Promise<{durable:true;inboxId:string}>{
 const parsed=ProviderApprovalEventSchema.safeParse(input);if(!parsed.success)throw new ApiFailure(400,'VALIDATION_ERROR');const event=parsed.data;
 if(runtime.approvals&&runtime.approvals.scopeId!==event.scopeId)throw new ApiFailure(403,'FORBIDDEN');
 if(runtime.approvals?.corpId&&event.corpId&&runtime.approvals.corpId!==event.corpId)throw new ApiFailure(403,'FORBIDDEN');
 const result=await runtime.db.transaction().execute(async db=>{
  await sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['approval.event',event.scopeId,event.eventId])},0))`.execute(db);
  await lockApprovalTemplate(db,event.scopeId,event.templateId);
  const previous=await db.selectFrom('approval_event').select(['id','inbox_id','safe_error_code','action']).where('scope_id','=',event.scopeId).where('event_id','=',event.eventId).executeTakeFirst();
  if(previous){
   const inbox=await db.selectFrom('approval_inbox').selectAll().where('id','=',previous.inbox_id).forUpdate().executeTakeFirstOrThrow();
   const mapping=await db.selectFrom('approval_mapping').selectAll().where('scope_id','=',event.scopeId).where('template_id','=',event.templateId).forShare().executeTakeFirst();
   if(inbox.instance_id!==event.instanceId||inbox.template_id!==event.templateId||previous.action!==event.action)throw new ApiFailure(409,'APPROVAL_DRAFT_STALE');
   if(previous.safe_error_code===null||previous.safe_error_code==='APPROVAL_TEMPLATE_IGNORED')return{inboxId:inbox.id,protected:true};
   const ignored=await db.selectFrom('approval_attempt').select('id').where('event_id','=',previous.id).where('phase','=','SOURCE').where('outcome','=','SKIPPED').where('safe_code','=','APPROVAL_TEMPLATE_IGNORED').executeTakeFirst();if(ignored)return{inboxId:inbox.id,protected:true};
   if(!mapping?.enabled||inbox.processing_state==='IGNORED'){await ignoreApprovalTemplate(db,inbox);await approvalAttempt(db,inbox.id,'SOURCE','SKIPPED','APPROVAL_TEMPLATE_IGNORED',null,null,previous.id);return{inboxId:inbox.id,protected:true};}
   const recovered=await db.selectFrom('approval_attempt').select('id').where('inbox_id','=',inbox.id).where('event_id','=',previous.id).where('phase','=','SOURCE').where('outcome','=','SUCCEEDED').where('safe_code','=', 'APPROVAL_RECEIPT_RECOVERED').executeTakeFirst();
   if(!recovered){const revisionId=await saveApprovalRevision(db,runtime,inbox,'RAW',{event});await approvalAttempt(db,inbox.id,'SOURCE','SUCCEEDED','APPROVAL_RECEIPT_RECOVERED',null,revisionId,previous.id);await queueApproval(db,runtime,inbox.id);}
   return{inboxId:inbox.id,protected:true};
  }
  await db.insertInto('approval_inbox').values({id:randomUUID(),scope_id:event.scopeId,instance_id:event.instanceId,template_id:event.templateId}).onConflict(c=>c.columns(['scope_id','instance_id']).doNothing()).execute();
  const inbox=await db.selectFrom('approval_inbox').selectAll().where('scope_id','=',event.scopeId).where('instance_id','=',event.instanceId).forUpdate().executeTakeFirstOrThrow();
  const mapping=await db.selectFrom('approval_mapping').selectAll().where('scope_id','=',event.scopeId).where('template_id','=',event.templateId).forShare().executeTakeFirst();
  if(inbox.template_id!==event.templateId)throw new ApiFailure(409,'APPROVAL_DRAFT_STALE');
  // A new, explicitly requested backfill may reopen one; replaying its old transport identity cannot.
  const reopen=options.reopenIgnored===true&&await isTemplateFiltered(db,inbox);
  const historicalRevocation=reopen?await db.selectFrom('approval_event').select('occurred_at').where('inbox_id','=',inbox.id).where('action','=','REVOKE').orderBy('occurred_at').limit(1).executeTakeFirst():undefined;
  if(!mapping?.enabled||(inbox.processing_state==='IGNORED'&&!reopen)||historicalRevocation){
   const eventId=randomUUID();await db.insertInto('approval_event').values({id:eventId,scope_id:event.scopeId,event_id:event.eventId,message_id:event.messageId,inbox_id:inbox.id,action:event.action,occurred_at:event.occurredAt,payload_revision_id:null,safe_error_code:'APPROVAL_TEMPLATE_IGNORED'}).execute();
   const tracked=inbox.source_state!=='UNKNOWN'||inbox.source_revision_id!==null||inbox.reservation_id!==null;
   const source=historicalRevocation?sourceFacts(inbox,'REVOKE',historicalRevocation.occurred_at.toISOString()).source:tracked&&event.action==='REVOKE'?sourceFacts(inbox,event.action,event.occurredAt).source:undefined;
   await ignoreApprovalTemplate(db,inbox,source);await approvalAttempt(db,inbox.id,'SOURCE','SKIPPED','APPROVAL_TEMPLATE_IGNORED',null,null,eventId);return{inboxId:inbox.id,protected:true};
  }
  let revisionId:string|null=null,safeError:string|null=null;
  try{revisionId=await saveApprovalRevision(db,runtime,inbox,'RAW',{event});}catch(error){if(!(error instanceof ApiFailure))throw error;if(error.status===503)safeError='PERSONAL_DATA_UNAVAILABLE';else if(error.status===413)safeError='APPROVAL_PAYLOAD_LIMIT';else throw error;}
  await db.insertInto('approval_event').values({id:randomUUID(),scope_id:event.scopeId,event_id:event.eventId,message_id:event.messageId,inbox_id:inbox.id,action:event.action,occurred_at:event.occurredAt,payload_revision_id:revisionId,safe_error_code:safeError}).execute();
  const facts=sourceFacts(inbox,event.action,event.occurredAt);let issues=persistedIssues(inbox);
  if(facts.source.state==='REVOKED')issues=[approvalIssue(inbox.reservation_id?'SOURCE_REVOKED':'APPROVAL_REVOKED',{phase:'SOURCE',severity:inbox.reservation_id?'WARNING':'BLOCKING',blocks:inbox.reservation_id?'NONE':'CREATE'})];
  if(safeError)issues=[...issues,approvalIssue('APPROVAL_PAYLOAD_LIMIT',{phase:'FETCH'})];
  await db.updateTable('approval_inbox').set({approval_link:safeApprovalLink(event.approvalLink,{instanceId:event.instanceId,corpId:runtime.approvals?.corpId??event.corpId})??inbox.approval_link,source_state:facts.source.state,revoked_at:facts.source.revokedAt,processing_state:inbox.reservation_id?'CREATED':facts.source.state==='REVOKED'?'REVOKED':safeError?'NEEDS_ACTION':'RECEIVED',issues:approvalJson(issues),claim_token:null,lease_until:null,version:inbox.version+1,updated_at:sql`clock_timestamp()`}).where('id','=',inbox.id).execute();
  await approvalAttempt(db,inbox.id,'SOURCE',safeError?'FAILED':'SUCCEEDED',safeError,null,revisionId);
  await queueApproval(db,runtime,inbox.id);await notifyApproval(db,runtime,inbox.id,issues,persistedIssues(inbox));
  return{inboxId:inbox.id,protected:safeError===null};
 });
 if(!result.protected)throw new ApiFailure(503,runtime.approvals?'APPROVAL_PAYLOAD_LIMIT':'PERSONAL_DATA_UNAVAILABLE');return{durable:true,inboxId:result.inboxId};
}
async function rowIdentities(db:ApprovalTransaction,inbox:Inbox,form:ProviderApprovalForm,mapping:ReturnType<typeof ApprovalMappingInputSchema.parse>):Promise<ApprovalRowIdentity[]>{
 const selected=form.fields.filter(f=>mapping.fields.table.key!==undefined?f.key===mapping.fields.table.key:f.label===mapping.fields.table.label);
 const table=ProviderApprovalTableValueSchema.safeParse(selected.length===1?selected[0]!.value:undefined);
 const rows=table.success?table.data:[];
 const previous=inbox.source_revision_id?await db.selectFrom('approval_row_map').selectAll().where('source_revision_id','=',inbox.source_revision_id).execute():[];
 return rows.map(row=>({rowId:previous.find(p=>p.original_row_number===row.originalRowNumber&&p.source_row_key===row.sourceRowKey)?.row_id??randomUUID(),originalRowNumber:row.originalRowNumber,sourceRowKey:row.sourceRowKey}));
}
export async function createOrderFromApprovalPayload(db:ApprovalTransaction,runtime:Runtime,inbox:Inbox,payload:ProtectedApprovalPayload,actorId:string|null,requestId:string){
 if(inbox.reservation_id)return inbox.reservation_id;if(inbox.revoked_at||inbox.source_state!=='AGREED')throw new ApiFailure(409,'APPROVAL_REVOKED');
 const created=await createApprovalReservation(db,runtime,toReservationPayload(payload),{inboxId:inbox.id,actorId,requestId});
 const complete:ProtectedApprovalPayload={...payload,rows:payload.rows.map(row=>({...row,memberId:row.rowId}))};
 const blacklist:ApprovalIssue[]=created.reservation.members.filter(member=>member.blacklistMatches.length>0).map(member=>{const row=complete.rows.find(r=>r.memberId===member.id);return approvalIssue('BLACKLIST_MATCH',{phase:'CREATE',severity:'WARNING',blocks:'ASSIGN_MEMBER',rowId:row?.rowId??null,originalRowNumber:row?.originalRowNumber??null});});
 complete.issues=[...complete.issues,...blacklist];
 const revisionId=await saveApprovalRevision(db,runtime,inbox,'NORMALIZED',complete,{actorId,mappingVersion:inbox.mapping_version,normalized:complete});
 await db.updateTable('approval_inbox').set({reservation_id:created.reservation.id,processing_state:'CREATED',normalized_revision_id:revisionId,issues:approvalJson(complete.issues),version:sql`version+1`,updated_at:sql`clock_timestamp()`}).where('id','=',inbox.id).execute();
 if(inbox.source_revision_id)for(const row of complete.rows)await db.updateTable('approval_row_map').set({member_id:row.memberId}).where('source_revision_id','=',inbox.source_revision_id).where('row_id','=',row.rowId).execute();
 await approvalAttempt(db,inbox.id,'CREATE','SUCCEEDED',null,actorId,revisionId);return created.reservation.id;
}
export async function processApprovalInbox(runtime:Runtime,id:string,phase:'FETCH'|'PARSE'|'RECOMMEND'='FETCH'):Promise<void>{
 if(phase==='RECOMMEND'){await recommendApproval(runtime,id);return;}
 const config=requireApprovals(runtime),claim=randomUUID();
 const snapshot=await runtime.db.transaction().execute(async db=>{
  const {inbox,mapping}=await lockApprovalAndTemplate(db,runtime,id);
  if(inbox.reservation_id||['REVOKED','IGNORED'].includes(inbox.processing_state))return null;
  if(!mapping?.enabled){await ignoreApprovalTemplate(db,inbox);await approvalAttempt(db,id,'FETCH','SKIPPED','APPROVAL_TEMPLATE_IGNORED');return null;}
  const now=(await sql<{now:Date}>`select clock_timestamp() as now`.execute(db)).rows[0]!.now;
  if(inbox.claim_token&&inbox.lease_until&&inbox.lease_until>now){await queueApproval(db,runtime,id,phase,Math.max(1,Math.ceil((inbox.lease_until.getTime()-now.getTime())/1000)));return null;}
  await db.updateTable('approval_inbox').set({claim_token:claim,lease_until:new Date(now.getTime()+60000),processing_state:'PROCESSING',version:inbox.version+1,updated_at:now}).where('id','=',id).execute();return{...inbox,version:inbox.version+1,claimedMappingVersion:mapping.version};
 });if(!snapshot)return;
 let created=false;
 try{
  let raw:unknown;
  // Reparse cached RAW only while its final agreement is still authoritative; a new event requires fresh details.
  if(phase==='PARSE'&&snapshot.source_state==='AGREED'&&snapshot.source_revision_id){const revision=await runtime.db.selectFrom('approval_payload_revision').selectAll().where('id','=',snapshot.source_revision_id).executeTakeFirst();if(revision)raw=config.vault.decrypt(revision.payload_encrypted as unknown as EncryptedApprovalPayload,{scopeId:snapshot.scope_id,inboxId:id,revisionId:revision.id,kind:'RAW'});}
  if(!ProviderApprovalFormSchema.safeParse(raw).success)raw=await config.provider.getInstance({scopeId:config.scopeId,instanceId:snapshot.instance_id,templateId:snapshot.template_id});
  const result=ProviderApprovalFormSchema.safeParse(raw);if(!result.success)throw new ApprovalDomainError('APPROVAL_DETAILS_UNAVAILABLE');const form=result.data;
  if(form.instanceId!==snapshot.instance_id||form.templateId!==snapshot.template_id||(config.corpId&&form.corpId&&config.corpId!==form.corpId))throw new ApprovalDomainError('APPROVAL_DETAILS_UNAVAILABLE');
  created=await runtime.db.transaction().execute(async db=>{
   const {inbox,mapping:mapped}=await lockApprovalAndTemplate(db,runtime,id);if(inbox.claim_token!==claim||inbox.version!==snapshot.version)return false;
   if(!mapped?.enabled){await ignoreApprovalTemplate(db,inbox);await approvalAttempt(db,id,'FETCH','SKIPPED','APPROVAL_TEMPLATE_IGNORED');return false;}
   if(mapped.version!==snapshot.claimedMappingVersion){await refreshApprovalClaim(db,runtime,inbox);return false;}
   const facts=sourceFacts(inbox,form.finalAction,form.submittedAt,'INSTANCE');let payload:ProtectedApprovalPayload|undefined,issues:ApprovalIssue[]=[];let identities:ApprovalRowIdentity[]=[];
   if(mapped?.enabled){const mapping=ApprovalMappingInputSchema.parse(mapped.mapping);identities=await rowIdentities(db,inbox,form,mapping);try{payload=parseApprovalPayload(form,mapping,identities);payload.approvalLink=safeApprovalLink(form.approvalLink,{instanceId:form.instanceId,corpId:config.corpId??form.corpId})??inbox.approval_link;issues=payload.issues;}catch(error){issues=[approvalIssue(error instanceof ApprovalDomainError?error.code:'APPROVAL_DETAILS_UNAVAILABLE')];}}
   // Parse/check valid identities and gender in memory before the first encrypted form revision is written.
   const rawId=await saveApprovalRevision(db,runtime,inbox,'RAW',form,{mappingVersion:mapped?.version??null,...(payload?{normalized:payload}:{})});
   for(const row of payload?identities:[])await db.insertInto('approval_row_map').values({inbox_id:id,source_revision_id:rawId,row_id:row.rowId,original_row_number:row.originalRowNumber,source_row_key:row.sourceRowKey}).execute();
   const waiting=!!mapped?.enabled&&facts.source.state==='RUNNING',refused=facts.source.state==='REFUSED';
   if(waiting||refused)issues=[];
   const normalizedId=payload&&facts.source.state==='AGREED'?await saveApprovalRevision(db,runtime,inbox,'NORMALIZED',payload,{mappingVersion:mapped?.version??null,normalized:payload}):null;
   if(facts.source.state==='REVOKED')issues=[approvalIssue('APPROVAL_REVOKED',{phase:'SOURCE'})];
   const next=await db.updateTable('approval_inbox').set({approval_link:payload?.approvalLink??inbox.approval_link,source_state:facts.source.state,revoked_at:facts.source.revokedAt,processing_state:facts.source.state==='REVOKED'?'REVOKED':refused||!mapped?.enabled?'IGNORED':waiting?'RECEIVED':'NEEDS_ACTION',source_revision_id:rawId,normalized_revision_id:normalizedId,mapping_id:mapped?.id??null,mapping_version:mapped?.version??null,issues:approvalJson(issues),claim_token:null,lease_until:null,version:inbox.version+1,updated_at:sql`clock_timestamp()`}).where('id','=',id).returningAll().executeTakeFirstOrThrow();
   await approvalAttempt(db,id,'FETCH','SUCCEEDED',null,null,rawId);await approvalAttempt(db,id,'PARSE',waiting||refused?'SKIPPED':payload?'SUCCEEDED':'FAILED',waiting||refused||payload?null:issues[0]?.code??'APPROVAL_DETAILS_UNAVAILABLE',null,normalizedId??rawId);
   if(payload?.canCreate&&facts.source.state==='AGREED'){
    // Parsed protected source survives a failed creation; order, members, audit and jobs roll back together.
    await sql`savepoint approval_create`.execute(db);
    try{await createOrderFromApprovalPayload(db,runtime,next,payload,null,randomUUID());await queueApproval(db,runtime,id,'RECOMMEND');await sql`set constraints all immediate`.execute(db);if(issues.length)await notifyApproval(db,runtime,id,issues,persistedIssues(inbox));await sql`release savepoint approval_create`.execute(db);return true;}
    catch(error){await sql`rollback to savepoint approval_create`.execute(db);await sql`release savepoint approval_create`.execute(db);const failed=approvalIssue('APPROVAL_DETAILS_UNAVAILABLE',{phase:'CREATE'});issues=[...issues,failed];await db.updateTable('approval_inbox').set({processing_state:'NEEDS_ACTION',issues:approvalJson(issues)}).where('id','=',id).execute();await approvalAttempt(db,id,'CREATE','FAILED',error instanceof ApiFailure?error.code:'APPROVAL_DETAILS_UNAVAILABLE',null,normalizedId);await notifyApproval(db,runtime,id,issues,persistedIssues(inbox));return false;}
   }
   await notifyApproval(db,runtime,id,issues,persistedIssues(inbox));return false;
  });
 }catch(error){
  const issue=approvalIssue(error instanceof ApprovalDomainError?error.code:'APPROVAL_DETAILS_UNAVAILABLE',{phase:'FETCH'});
  await runtime.db.transaction().execute(async db=>{const {inbox,mapping}=await lockApprovalAndTemplate(db,runtime,id);if(inbox.claim_token!==claim)return;if(!mapping?.enabled){await ignoreApprovalTemplate(db,inbox);await approvalAttempt(db,id,'FETCH','SKIPPED','APPROVAL_TEMPLATE_IGNORED');return;}if(mapping.version!==snapshot.claimedMappingVersion){await refreshApprovalClaim(db,runtime,inbox);return;}await db.updateTable('approval_inbox').set({processing_state:inbox.reservation_id?'CREATED':inbox.revoked_at?'REVOKED':'NEEDS_ACTION',claim_token:null,lease_until:null,issues:approvalJson([issue]),version:inbox.version+1,updated_at:sql`clock_timestamp()`}).where('id','=',id).execute();await approvalAttempt(db,id,'FETCH','FAILED',issue.code);await notifyApproval(db,runtime,id,[issue],persistedIssues(inbox));});
 }
 if(created)await recommendApproval(runtime,id);
}
async function refreshApprovalClaim(db:ApprovalTransaction,runtime:Runtime,inbox:Inbox){
 await db.updateTable('approval_inbox').set({processing_state:'RECEIVED',claim_token:null,lease_until:null,version:inbox.version+1,updated_at:sql`clock_timestamp()`}).where('id','=',inbox.id).execute();await queueApproval(db,runtime,inbox.id,'FETCH');
}
export async function recommendApproval(runtime:Runtime,id:string):Promise<void>{
 const current=await runtime.db.selectFrom('approval_inbox').selectAll().where('id','=',id).where('scope_id','=',requireApprovals(runtime).scopeId).executeTakeFirst();if(!current?.reservation_id)return;
 const mapping=await runtime.db.selectFrom('approval_mapping').select('enabled').where('scope_id','=',current.scope_id).where('template_id','=',current.template_id).executeTakeFirst();if(!mapping?.enabled)return;
 let shortage=true;
 try{const context=await allocationContext(runtime.db,current.reservation_id);const ids=context.members.filter(m=>m.status==='ACTIVE'&&!m.completed).map(m=>m.id);if(!ids.length)shortage=false;else{const result=generateAllocationProposal(context,{expectedVersion:1,strategy:'RECOMMENDED',memberIds:ids,during:context.reservation.during,preferredRoomTypeId:null,preferredTags:[]},{policy:'APPEND',splitByGender:true});shortage=!result.allowed||result.unassignedMemberIds.length>0;}}catch{/* A failed recommendation never rolls back the created order. */}
 await runtime.db.transaction().execute(async db=>{const {inbox,mapping}=await lockApprovalAndTemplate(db,runtime,id);if(!mapping?.enabled||inbox.reservation_id!==current.reservation_id)return;const previous=persistedIssues(inbox),issues=previous.filter(i=>i.code!=='ROOM_SHORTAGE');if(shortage)issues.push(approvalIssue('ROOM_SHORTAGE',{phase:'RECOMMEND',severity:'WARNING',blocks:'NONE'}));await db.updateTable('approval_inbox').set({issues:approvalJson(issues),version:inbox.version+1,updated_at:sql`clock_timestamp()`}).where('id','=',id).execute();await approvalAttempt(db,id,'RECOMMEND',shortage?'FAILED':'SUCCEEDED',shortage?'ROOM_SHORTAGE':null);if(shortage&&!previous.some(i=>i.code==='ROOM_SHORTAGE'))await notifyApproval(db,runtime,id,issues.filter(i=>i.code==='ROOM_SHORTAGE'),previous);});
}
