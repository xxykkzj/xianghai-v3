import { ApprovalIssueSchema, ApprovalResponseSchema, ApprovalSummarySchema, type ApprovalAction, type ApprovalIssue } from '@hms/contracts';
import { toSafeApprovalProjection } from '@hms/domain/server';
import { redactSensitiveText } from '@hms/domain';
import { ApiFailure } from './errors.js';
import type { Runtime } from './runtime.js';
import { isTemplateFiltered, loadApprovalPayload, requireApprovals, type ApprovalDatabase, type Inbox } from './approval-common.js';
export function persistedIssues(inbox:Inbox):ApprovalIssue[]{if(!Array.isArray(inbox.issues))throw new Error('APPROVAL_ISSUES_INVALID');return inbox.issues.map(i=>ApprovalIssueSchema.parse(i));}
export async function approvalSummary(db:ApprovalDatabase,inbox:Inbox){
 const issues=persistedIssues(inbox),reservation=inbox.reservation_id?await db.selectFrom('reservation').select(['id','reference']).where('id','=',inbox.reservation_id).executeTakeFirstOrThrow():null;
 const mapping=await db.selectFrom('approval_mapping').select(['enabled','version']).where('scope_id','=',inbox.scope_id).where('template_id','=',inbox.template_id).executeTakeFirst(),enabled=mapping?.enabled===true,current=enabled&&mapping.version===inbox.mapping_version,filtered=await isTemplateFiltered(db,inbox);
 const actions:ApprovalAction[]=reservation?(enabled?['OPEN_RESERVATION','RECOMMEND']:['OPEN_RESERVATION']):!enabled||filtered?[]:inbox.source_state==='REVOKED'?[]:inbox.processing_state==='PROCESSING'?[]:['RETRY_FETCH','IGNORE'];
 // Reparse deliberately applies the current enabled mapping to the saved source;
 // direct corrections and creation still require its previous parse to be current.
 if(enabled&&!filtered&&!reservation&&inbox.source_state==='AGREED'&&inbox.processing_state==='NEEDS_ACTION'&&inbox.normalized_revision_id){if(current)actions.push('CORRECT');actions.push('RETRY_PARSE');if(current&&!issues.some(i=>i.blocks==='CREATE'))actions.push('CREATE');}
 return ApprovalSummarySchema.parse({id:inbox.id,version:inbox.version,instanceReference:redactSensitiveText(inbox.instance_id),templateId:redactSensitiveText(inbox.template_id),source:{state:inbox.source_state,revokedAt:inbox.revoked_at?.toISOString()??null},processingState:inbox.processing_state,needsAttention:enabled&&inbox.processing_state!=='IGNORED'&&issues.length>0,reservation,receivedAt:inbox.received_at.toISOString(),updatedAt:inbox.updated_at.toISOString(),issueCounts:{warning:issues.filter(i=>i.severity==='WARNING').length,blocking:issues.filter(i=>i.severity==='BLOCKING').length},allowedActions:actions});
}
export async function approvalResponse(db:ApprovalDatabase,runtime:Runtime,id:string){
 const inbox=await db.selectFrom('approval_inbox').selectAll().where('id','=',id).where('scope_id','=',requireApprovals(runtime).scopeId).executeTakeFirst();if(!inbox)throw new ApiFailure(404,'NOT_FOUND');
 const payload=inbox.normalized_revision_id?await loadApprovalPayload(db,runtime,inbox,inbox.normalized_revision_id):null;
 const projection=payload?toSafeApprovalProjection(payload):null;
 const attempts=await db.selectFrom('approval_attempt').selectAll().where('inbox_id','=',id).orderBy('created_at','desc').orderBy('id','desc').limit(100).execute();
 return ApprovalResponseSchema.parse({approval:{...await approvalSummary(db,inbox),mappingVersion:inbox.mapping_version,parsed:payload?.during&&payload.computedNights?{during:payload.during,computedNights:payload.computedNights,declaredDuration:payload.declaredDuration,referrer:projection?.referrer??null,approvalLink:inbox.approval_link}:null,rows:projection?.rows??[],issues:persistedIssues(inbox),attempts:attempts.map(a=>({id:a.id,phase:a.phase,outcome:a.outcome,safeCode:a.safe_code,occurredAt:a.created_at.toISOString()}))}});
}
