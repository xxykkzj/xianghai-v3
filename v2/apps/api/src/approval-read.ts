import { sql, type InferResult } from 'kysely';
import { ApprovalIssueSchema, ApprovalResponseSchema, ApprovalSummarySchema, type ApprovalAction, type ApprovalIssue } from '@hms/contracts';
import { toSafeApprovalProjection } from '@hms/domain/server';
import { redactSensitiveText } from '@hms/domain';
import { ApiFailure } from './errors.js';
import type { Runtime } from './runtime.js';
import { isTemplateFiltered, loadApprovalPayload, requireApprovals, type ApprovalDatabase, type Inbox } from './approval-common.js';
export function persistedIssues(inbox:Inbox):ApprovalIssue[]{if(!Array.isArray(inbox.issues))throw new Error('APPROVAL_ISSUES_INVALID');return inbox.issues.map(i=>ApprovalIssueSchema.parse(i));}
export function canRegisterApproval(inbox: Inbox, mapping?: { enabled: boolean; version: number }) {
 return mapping?.enabled === true && mapping.version === inbox.mapping_version && inbox.source_state === 'AGREED'
  && !inbox.revoked_at && !inbox.closed_at && !!inbox.normalized_revision_id && ['NEEDS_ACTION','CREATED'].includes(inbox.processing_state);
}

export function canChangeClosure(inbox: Inbox) {
 return inbox.source_state === 'AGREED' && !inbox.revoked_at && !inbox.claim_token
  && inbox.processing_state !== 'IGNORED' && inbox.processing_state !== 'PROCESSING';
}

export function approvalRows(db: ApprovalDatabase, scopeId: string) {
 return db.selectFrom('approval_inbox as i')
  .leftJoin('approval_mapping as m', join => join.onRef('m.scope_id','=','i.scope_id').onRef('m.template_id','=','i.template_id'))
  .leftJoin('reservation as r','r.id','i.reservation_id')
  .where('i.scope_id','=',scopeId).selectAll('i')
  .select(['m.enabled as enabled','m.version as currentVersion','r.reference as reservationReference'])
  .select(sql<boolean>`m.enabled is true and i.source_state = 'AGREED' and i.revoked_at is null
   and i.closed_at is null and i.processing_state <> 'IGNORED'
   and (i.registered_count is null or coalesce(i.effective_total > i.registered_count, false)
    or (i.effective_total is null and i.normalized_revision_id is not null)
    or i.issues @> '[{"phase":"PARSE"}]'::jsonb or i.issues @> '[{"phase":"FETCH"}]'::jsonb)`.as('needsAttention'));
}

type ApprovalRow = InferResult<ReturnType<typeof approvalRows>>[number];
export async function approvalSummary(db: ApprovalDatabase, inbox: ApprovalRow) {
 const {effective_total: total, registered_count: registered, needsAttention} = inbox;
 const progress = {total, registered, remaining: total === null || registered === null ? null : Math.max(0,total-registered)};
 const issues = persistedIssues(inbox);
 const reservation = inbox.reservation_id ? {id: inbox.reservation_id, reference: inbox.reservationReference} : null;
 const mapping = inbox.enabled && inbox.currentVersion ? {enabled:true,version:inbox.currentVersion} : undefined;
 const actions: ApprovalAction[] = reservation ? ['OPEN_RESERVATION'] : [];
 if (canChangeClosure(inbox)) actions.push(inbox.closed_at ? 'REOPEN' : 'CLOSE');
 if (!inbox.closed_at && mapping) {
  if (!reservation && !inbox.revoked_at && inbox.processing_state !== 'PROCESSING' && !await isTemplateFiltered(db,inbox)) {
   actions.push('RETRY_FETCH','IGNORE');
   if (inbox.source_state === 'AGREED' && inbox.processing_state === 'NEEDS_ACTION' && inbox.normalized_revision_id) {
    if (mapping.version === inbox.mapping_version) actions.push('CORRECT');
    actions.push('RETRY_PARSE');
   }
  }
  if (canRegisterApproval(inbox,mapping)) actions.push('REGISTER');
 }
 return ApprovalSummarySchema.parse({
  progress, id:inbox.id, version:inbox.version, closedAt:inbox.closed_at?.toISOString()??null,
  instanceReference:redactSensitiveText(inbox.instance_id),templateId:redactSensitiveText(inbox.template_id),
  source:{state:inbox.source_state,revokedAt:inbox.revoked_at?.toISOString()??null},
  processingState:inbox.processing_state,needsAttention,reservation,
  receivedAt:inbox.received_at.toISOString(),updatedAt:inbox.updated_at.toISOString(),
  issueCounts:{warning:issues.filter(i=>i.severity==='WARNING').length,blocking:issues.filter(i=>i.severity==='BLOCKING').length},
  allowedActions:actions,
 });
}
export async function approvalResponse(db:ApprovalDatabase,runtime:Runtime,id:string){
 const inbox=await approvalRows(db,requireApprovals(runtime).scopeId).where('i.id','=',id).executeTakeFirst();
 if(!inbox)throw new ApiFailure(404,'NOT_FOUND');
 const payload=inbox.normalized_revision_id?await loadApprovalPayload(db,runtime,inbox,inbox.normalized_revision_id):null;
 const projection=payload?toSafeApprovalProjection(payload):null;
 const attempts=await db.selectFrom('approval_attempt').selectAll().where('inbox_id','=',id).orderBy('created_at','desc').orderBy('id','desc').limit(100).execute();
 const batches=await db.selectFrom('card_batch').where('approval_inbox_id','=',id)
  .select(['id','recipient_name as recipientName','headcount','card_count as cardCount','returned_count as returnedCount','issued_at as issuedAt','expires_on as expiresOn'])
  .orderBy('issued_at','desc').orderBy('id','desc').execute();
 const registration = {
  recipientName: projection?.referrer || projection?.rows.find(row=>row.name)?.name || '',
  teamName: payload?.teamName ?? '', arrivalOn: projection?.startDate ?? null,
  departureOn: payload?.during?.to ?? null, expiresOn: projection?.lastNight ?? null,
 };
 return ApprovalResponseSchema.parse({approval:{
  registration,
  batches:batches.map(row=>({...row,issuedAt:row.issuedAt.toISOString()})),
  ...await approvalSummary(db,inbox),
  mappingVersion:inbox.mapping_version,
  parsed:payload?.during&&payload.computedNights?{during:payload.during,computedNights:payload.computedNights,declaredDuration:payload.declaredDuration,referrer:projection?.referrer??null,approvalLink:inbox.approval_link}:null,
  rows:projection?.rows??[],issues:persistedIssues(inbox),
  attempts:attempts.map(a=>({id:a.id,phase:a.phase,outcome:a.outcome,safeCode:a.safe_code,occurredAt:a.created_at.toISOString()}))}});
}
