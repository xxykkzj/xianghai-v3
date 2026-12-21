import { randomUUID } from 'node:crypto';
import { sql, type Selectable, type Transaction } from 'kysely';
import { fromKysely } from 'pg-boss';
import type { FastifyRequest } from 'fastify';
import type { ApprovalInboxTable, Database, JsonValue } from '@hms/db';
import { capabilitiesForRoles, createApiError, type ApprovalIssue, type Capability } from '@hms/contracts';
import { ApprovalDomainError, maskIdentityDocument, redactSensitive } from '@hms/domain';
import { ProtectedApprovalPayloadSchema, type ProtectedApprovalPayload } from '@hms/contracts/server';
import type { EncryptedApprovalPayload } from '@hms/domain/server';
import type { Runtime } from './runtime.js';
import { demoScope, demoTemplate } from './configured-services.js';
import { ApiFailure } from './errors.js';
import { authenticate } from './authentication.js';
import { idempotent, type Outcome } from './mutations.js';
import { asJson, requireVersion } from './inventory-common.js';
export type ApprovalTransaction=Transaction<Database>;
export type ApprovalDatabase=Runtime['db']|ApprovalTransaction;
export type Inbox=Selectable<ApprovalInboxTable>;
export function approvalJson(value:unknown){return sql<JsonValue>`${JSON.stringify(value)}::jsonb`;}
export function requireApprovals(runtime:Runtime){if(!runtime.approvals)throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');return runtime.approvals;}
export async function lockApproval(db:ApprovalTransaction,runtime:Runtime,id:string,version?:number){const row=await db.selectFrom('approval_inbox').selectAll().where('id','=',id).where('scope_id','=',requireApprovals(runtime).scopeId).forUpdate().executeTakeFirst();if(!row)throw new ApiFailure(404,'NOT_FOUND');if(version!==undefined)requireVersion(row.version,version);return row;}
/** Template advisory locks precede inbox locks; mapping row locks follow inbox locks, never the reverse. */
export async function lockApprovalTemplate(db:ApprovalTransaction,scopeId:string,templateId:string){
 await sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['approval.mapping',scopeId,templateId])},0))`.execute(db);
}
export async function lockApprovalAndTemplate(db:ApprovalTransaction,runtime:Runtime,id:string){
 const found=await db.selectFrom('approval_inbox').select(['template_id','scope_id']).where('id','=',id).where('scope_id','=',requireApprovals(runtime).scopeId).executeTakeFirst();if(!found)throw new ApiFailure(404,'NOT_FOUND');
 await lockApprovalTemplate(db,found.scope_id,found.template_id);const inbox=await lockApproval(db,runtime,id);
 const mapping=await db.selectFrom('approval_mapping').selectAll().where('scope_id','=',found.scope_id).where('template_id','=',found.template_id).forShare().executeTakeFirst();return{inbox,mapping};
}
/** NULL current mapping identifies a template-filtered item; immutable revisions keep their mapping versions. */
export async function isTemplateFiltered(db:ApprovalDatabase,inbox:Inbox){
 if(inbox.processing_state!=='IGNORED'||inbox.source_state==='REFUSED')return false;
 const historicalTemplateIssue=Array.isArray(inbox.issues)&&inbox.issues.some(issue=>issue!==null&&typeof issue==='object'&&!Array.isArray(issue)&&issue.code==='APPROVAL_TEMPLATE_IGNORED');
 if(inbox.mapping_id!==null&&!historicalTemplateIssue)return false;
 // Older manual ignores could precede the first parse (and have no mapping pointer). Preserve that intent.
 // Inbox versions, not transaction start timestamps, order these serialized explicit actions.
 const explicit=await db.selectFrom('audit_event').select('action').where('entity_type','=','approval_inbox').where('entity_id','=',inbox.id).where('action','in',['approval.ignored','approval.retry']).orderBy(sql<number>`coalesce((before_after->'after'->>'version')::integer,0)`,'desc').limit(1).executeTakeFirst();
 return explicit?.action!=='approval.ignored';
}
/** Stop new collection while retaining immutable history, created links and revocation tombstones. */
export async function ignoreApprovalTemplate(db:ApprovalTransaction,inbox:Inbox,source:{state:Inbox['source_state'];revokedAt:string|null}={state:inbox.source_state,revokedAt:inbox.revoked_at?.toISOString()??null}){
 const keepMapping=inbox.reservation_id!==null||source.revokedAt!==null||(inbox.processing_state==='IGNORED'&&!await isTemplateFiltered(db,inbox));
 await db.updateTable('approval_inbox').set({...(keepMapping?{}:{mapping_id:null,mapping_version:null}),source_state:source.state,revoked_at:source.revokedAt,processing_state:inbox.reservation_id?'CREATED':source.revokedAt?'REVOKED':'IGNORED',issues:approvalJson(inbox.issues),claim_token:null,lease_until:null,version:inbox.version+1,updated_at:sql`clock_timestamp()`}).where('id','=',inbox.id).execute();
}
export async function loadApprovalPayload(db:ApprovalDatabase,runtime:Runtime,inbox:Pick<Inbox,'id'|'scope_id'>,revisionId:string):Promise<ProtectedApprovalPayload>{
 const revision=await db.selectFrom('approval_payload_revision').selectAll().where('id','=',revisionId).where('inbox_id','=',inbox.id).executeTakeFirst();if(!revision||revision.kind==='RAW')throw new ApiFailure(409,'APPROVAL_DRAFT_STALE');
 const config=requireApprovals(runtime);
 try {
  return ProtectedApprovalPayloadSchema.parse(config.vault.decrypt(revision.payload_encrypted as unknown as EncryptedApprovalPayload,{scopeId:inbox.scope_id,inboxId:inbox.id,revisionId:revision.id,kind:revision.kind}));
 } catch {
  throw new ApiFailure(409,'APPROVAL_DETAILS_UNAVAILABLE');
 }
}
export async function saveApprovalRevision(db:ApprovalTransaction,runtime:Runtime,inbox:Inbox,kind:'RAW'|'NORMALIZED'|'CORRECTION',value:unknown,options:{actorId?:string|null;mappingVersion?:number|null;normalized?:ProtectedApprovalPayload}={}){
 const config=requireApprovals(runtime),id=randomUUID();
 const previous=await db.selectFrom('approval_payload_revision').select('version').where('inbox_id','=',inbox.id).orderBy('version','desc').limit(1).executeTakeFirst();
 const fingerprints=options.normalized?.rows.flatMap(row=>{
  if(!row.document)return[];if(!runtime.personalData)throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');
  return[{rowId:row.rowId,type:row.document.type,hmac:runtime.personalData.identity.fingerprint(row.document.type,row.document.number),masked:maskIdentityDocument(row.document).masked}];
 })??[];
 let encrypted:EncryptedApprovalPayload,contentHmac:string|null;try{encrypted=config.vault.encrypt(value,{scopeId:inbox.scope_id,inboxId:inbox.id,revisionId:id,kind});contentHmac=kind==='RAW'&&options.normalized===undefined?null:config.vault.fingerprint(value);}catch{throw new ApiFailure(413,'APPROVAL_PAYLOAD_LIMIT');}
 await db.insertInto('approval_payload_revision').values({id,inbox_id:inbox.id,kind,version:(previous?.version??0)+1,mapping_version:options.mappingVersion??null,actor_id:options.actorId??null,payload_encrypted:asJson(encrypted),identity_fingerprints:approvalJson(fingerprints),content_hmac:contentHmac}).execute();return id;
}
export async function queueApproval(db:ApprovalTransaction,runtime:Runtime,inboxId:string,phase:'FETCH'|'PARSE'='FETCH',startAfter?:number){
 if(!await runtime.boss.send(runtime.approvalQueue,{inboxId,phase},{db:fromKysely(db),...(startAfter===undefined?{}:{startAfter})}))throw new Error('APPROVAL_ENQUEUE_FAILED');
}
export async function approvalAttempt(db:ApprovalTransaction,inboxId:string,phase:'FETCH'|'PARSE'|'SOURCE',outcome:'SUCCEEDED'|'FAILED'|'SKIPPED',safeCode:string|null=null,actorId:string|null=null,revisionId:string|null=null,eventId:string|null=null){await db.insertInto('approval_attempt').values({id:randomUUID(),inbox_id:inboxId,phase,outcome,safe_code:safeCode,actor_id:actorId,revision_id:revisionId,event_id:eventId}).execute();}
function approvalIssueIdentity(issue:ApprovalIssue){return JSON.stringify([issue.code,issue.phase,issue.severity,issue.blocks,issue.rowId,issue.originalRowNumber,issue.field]);}
export async function isDemoApproval(db:ApprovalDatabase, inboxId:string) {
 const row = await db.selectFrom('approval_inbox').select(['scope_id','template_id']).where('id','=',inboxId).executeTakeFirst();
 // 升级前生成的演示记录可能仍在官方应用范围内。
 return row?.template_id === demoTemplate || row?.scope_id === demoScope || row?.scope_id.startsWith(demoScope + ':') || row?.scope_id === 'o1:offline';
}
export async function notifyApproval(db:ApprovalTransaction,runtime:Runtime,inboxId:string,issues:readonly ApprovalIssue[],previousIssues:readonly ApprovalIssue[]=[]){
 // Compare stable business fields, not JSON object/array serialization order. Callers hold the inbox row lock.
 const seen=new Set(previousIssues.map(approvalIssueIdentity)),newIssues=issues.filter(issue=>{const key=approvalIssueIdentity(issue);if(seen.has(key))return false;seen.add(key);return true;});
 if(!newIssues.length || await isDemoApproval(db,inboxId))return;const eventId=randomUUID();await db.insertInto('outbox').values({id:eventId,topic:'approval.attention',payload:{approvalId:inboxId,issueCodes:[...new Set(newIssues.map(i=>i.code))],text:'住宿审批需要核对，请前台打开审批收件箱处理。'},last_error:null,completed_at:null}).execute();
 if(!await runtime.boss.send(runtime.outboxQueue,{eventId},{db:fromKysely(db)}))throw new Error('APPROVAL_NOTIFICATION_ENQUEUE_FAILED');
}
async function approvalAuditSnapshot(db:ApprovalTransaction,runtime:Runtime,actorId:string,operation:string,body?:JsonValue):Promise<{entityType:string;entityId:string;facts:JsonValue}|null>{
 let id=operation.split(':')[1];const kind=operation.startsWith('approval.mapping.')?'approval_mapping':operation.startsWith('approval.correction.')?'approval_correction_draft':operation.startsWith('approval.backfill.')?'approval_backfill':'approval_inbox';
 if(kind==='approval_backfill'&&body&&typeof body==='object'&&!Array.isArray(body)&&body.backfill&&typeof body.backfill==='object'&&!Array.isArray(body.backfill)&&typeof body.backfill.id==='string')id=body.backfill.id;
 if(!id)return null;
 let facts:unknown=null;
 if(kind==='approval_mapping'){
  const row=await db.selectFrom('approval_mapping').select(['version','enabled','mapping']).where('id','=',id).where('scope_id','=',requireApprovals(runtime).scopeId).executeTakeFirst();
  if(row)facts={version:row.version,enabled:row.enabled,mapping:redactSensitive(row.mapping)};
 }else if(kind==='approval_correction_draft'){
  const row=await db.selectFrom('approval_correction_draft').selectAll().where('id','=',id).where('actor_id','=',actorId).executeTakeFirst();
  if(row){const inbox=await db.selectFrom('approval_inbox').selectAll().where('id','=',row.inbox_id).where('scope_id','=',requireApprovals(runtime).scopeId).executeTakeFirstOrThrow();const payload=await loadApprovalPayload(db,runtime,inbox,row.payload_revision_id);facts={version:row.version,inboxId:row.inbox_id,inboxVersion:row.inbox_version,sourceRevisionId:row.source_revision_id,payloadRevisionId:row.payload_revision_id,mappingVersion:row.mapping_version,rowCount:payload.rows.length,rowIds:payload.rows.map(item=>item.rowId),consumed:row.consumed_at!==null};}
 }else if(kind==='approval_backfill'){
  const row=await db.selectFrom('approval_backfill').selectAll().where('id','=',id).where('scope_id','=',requireApprovals(runtime).scopeId).executeTakeFirst();if(row)facts={version:row.version,state:row.state,from:row.from_at.toISOString(),to:row.to_at.toISOString(),templateCount:row.template_ids.length,scanned:row.scanned_count,accepted:row.received_count};
 }else{
  const row=await db.selectFrom('approval_inbox').selectAll().where('id','=',id).where('scope_id','=',requireApprovals(runtime).scopeId).executeTakeFirst();if(row)facts={version:row.version,sourceState:row.source_state,processingState:row.processing_state,reservationId:row.reservation_id,sourceRevisionId:row.source_revision_id,normalizedRevisionId:row.normalized_revision_id,mappingVersion:row.mapping_version,revoked:row.revoked_at!==null,closedAt:row.closed_at?.toISOString()??null};
 }
 return{entityType:kind,entityId:id,facts:asJson(facts)};
}
export async function approvalWrite(runtime:Runtime,request:FastifyRequest,operation:string,input:unknown,capability:Capability,perform:(db:ApprovalTransaction,actorId:string,captureBefore:()=>Promise<void>)=>Promise<Outcome>,note?:string):Promise<Outcome>{
 if(!request.actor)throw new ApiFailure(401,'AUTH_REQUIRED');const actorId=request.actor.id,key=request.headers['idempotency-key'];if(typeof key!=='string')throw new ApiFailure(400,'IDEMPOTENCY_REQUIRED');const config=requireApprovals(runtime);
 return runtime.db.transaction().execute(async db=>{
  await db.selectFrom('staff').select('id').where('id','=',actorId).forUpdate().execute();const actor=await authenticate(db,request);if(!capabilitiesForRoles(actor.roles).includes(capability))throw new ApiFailure(403,'FORBIDDEN');
  const previous=await db.selectFrom('idempotency').select('operation').where('actor_id','=',actorId).where('key','=',key).where('operation','like','approval.%').executeTakeFirst();if(previous&&previous.operation!==operation)throw new ApiFailure(409,'IDEMPOTENCY_CONFLICT');
  return idempotent(db,actorId,operation,key,{fingerprint:config.vault.fingerprint(input)},async()=>{
   await sql`savepoint approval_write`.execute(db);
   try{const captured:{before:Awaited<ReturnType<typeof approvalAuditSnapshot>>}={before:null};const captureBefore=async()=>{captured.before=await approvalAuditSnapshot(db,runtime,actorId,operation);};const result=await perform(db,actorId,captureBefore);const after=await approvalAuditSnapshot(db,runtime,actorId,operation,result.body);const entity=after??captured.before;await db.insertInto('audit_event').values({actor_id:actorId,action:operation.split(':')[0]!,entity_type:entity?.entityType??'approval_operation',entity_id:entity?.entityId??operation,before_after:asJson(redactSensitive({capability,...(note?{note}:{}),before:captured.before?.facts??null,after:after?.facts??null})),request_id:request.id}).execute();await sql`set constraints all immediate`.execute(db);await sql`release savepoint approval_write`.execute(db);return result;}
   catch(caught){const error=caught instanceof ApprovalDomainError?new ApiFailure(409,caught.code):caught;if(!(error instanceof ApiFailure)||error.status>=500)throw error;await sql`rollback to savepoint approval_write`.execute(db);await sql`release savepoint approval_write`.execute(db);return{status:error.status,body:asJson(createApiError(error.code,request.id))};}
  });
 });
}
