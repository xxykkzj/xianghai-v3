import { sql } from 'kysely';
import { ApprovalIssueSchema, ApprovalResponseSchema, ApprovalSummarySchema, type ApprovalSummary, type ApprovalAction, type ApprovalIssue } from '@hms/contracts';
import { toSafeApprovalProjection } from '@hms/domain/server';
import { redactSensitiveText } from '@hms/domain';
import { ApiFailure } from './errors.js';
import type { Runtime } from './runtime.js';
import { isTemplateFiltered, loadApprovalPayload, requireApprovals, type ApprovalDatabase, type Inbox } from './approval-common.js';
export function persistedIssues(inbox:Inbox):ApprovalIssue[]{if(!Array.isArray(inbox.issues))throw new Error('APPROVAL_ISSUES_INVALID');return inbox.issues.map(i=>ApprovalIssueSchema.parse(i));}
export function canRegisterApproval(inbox: Inbox, mapping?: { enabled: boolean; version: number }) {
 return mapping?.enabled === true && mapping.version === inbox.mapping_version && inbox.source_state === 'AGREED'
  && !inbox.revoked_at && !!inbox.normalized_revision_id && ['NEEDS_ACTION','CREATED'].includes(inbox.processing_state);
}

type Progress = NonNullable<ApprovalSummary['progress']>;
export async function approvalProgress(db: ApprovalDatabase, runtime: Runtime, inboxes: Inbox[]): Promise<Map<string, Progress>> {
 if (!inboxes.length) return new Map();
 const rows = await db.selectFrom('approval_inbox as i')
  .leftJoin('card_batch as b','b.approval_inbox_id','i.id')
  .where('i.id','in',inboxes.map(inbox=>inbox.id)).groupBy('i.id')
  .select([
   'i.id',
   sql<number | null>`nullif((select count(*)::int from approval_row_map r where r.source_revision_id=i.source_revision_id),0)`.as('sourceTotal'),
   sql<string | null>`coalesce((
    select d.payload_revision_id
    from approval_correction_draft d
    join approval_mapping m on m.id=i.mapping_id and m.enabled and m.version=d.mapping_version
    where d.inbox_id=i.id and d.inbox_version=i.version and d.source_revision_id=i.source_revision_id
     and d.mapping_version=i.mapping_version and d.consumed_at is null and d.version > 1
    order by d.updated_at desc,d.id desc limit 1
   ),i.normalized_revision_id)`.as('revisionId'),
   sql<number | null>`case when count(b.id)=count(b.headcount) then coalesce(sum(b.headcount),0)::float8 end`.as('registered'),
  ]).execute();
 const byId = new Map(inboxes.map(inbox=>[inbox.id,inbox]));
 return new Map(await Promise.all(rows.map(async ({id,revisionId,registered,sourceTotal}) => {
  const total = revisionId ? (await loadApprovalPayload(db,runtime,byId.get(id)!,revisionId)).rows.length : sourceTotal;
  return [id,{total,registered,remaining:total===null||registered===null?null:Math.max(0,total-registered)}] as const;
 })));
}

export async function approvalSummary(db:ApprovalDatabase,inbox:Inbox,progress:Progress){
 const issues=persistedIssues(inbox),reservation=inbox.reservation_id?await db.selectFrom('reservation').select(['id','reference']).where('id','=',inbox.reservation_id).executeTakeFirstOrThrow():null;
 const mapping=await db.selectFrom('approval_mapping').select(['enabled','version']).where('scope_id','=',inbox.scope_id).where('template_id','=',inbox.template_id).executeTakeFirst(),enabled=mapping?.enabled===true,current=enabled&&mapping.version===inbox.mapping_version,filtered=await isTemplateFiltered(db,inbox);
 const actions:ApprovalAction[]=reservation?['OPEN_RESERVATION']:!enabled||filtered?[]:inbox.source_state==='REVOKED'?[]:inbox.processing_state==='PROCESSING'?[]:['RETRY_FETCH','IGNORE'];
 if(enabled&&!filtered&&!reservation&&inbox.source_state==='AGREED'&&inbox.processing_state==='NEEDS_ACTION'&&inbox.normalized_revision_id){if(current)actions.push('CORRECT');actions.push('RETRY_PARSE');}
 if(canRegisterApproval(inbox,mapping))actions.push('REGISTER');
 const needsAttention=enabled&&inbox.source_state==='AGREED'&&!inbox.revoked_at&&inbox.processing_state!=='IGNORED'
  && ((progress.remaining??0)>0||issues.some(issue=>issue.phase==='PARSE'||issue.phase==='FETCH'));
 return ApprovalSummarySchema.parse({progress,id:inbox.id,version:inbox.version,instanceReference:redactSensitiveText(inbox.instance_id),templateId:redactSensitiveText(inbox.template_id),source:{state:inbox.source_state,revokedAt:inbox.revoked_at?.toISOString()??null},processingState:inbox.processing_state,needsAttention,reservation,receivedAt:inbox.received_at.toISOString(),updatedAt:inbox.updated_at.toISOString(),issueCounts:{warning:issues.filter(i=>i.severity==='WARNING').length,blocking:issues.filter(i=>i.severity==='BLOCKING').length},allowedActions:actions});
}
export async function approvalResponse(db:ApprovalDatabase,runtime:Runtime,id:string){
 const inbox=await db.selectFrom('approval_inbox').selectAll().where('id','=',id).where('scope_id','=',requireApprovals(runtime).scopeId).executeTakeFirst();if(!inbox)throw new ApiFailure(404,'NOT_FOUND');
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
  ...await approvalSummary(db,inbox,(await approvalProgress(db,runtime,[inbox])).get(id)!),
  mappingVersion:inbox.mapping_version,
  parsed:payload?.during&&payload.computedNights?{during:payload.during,computedNights:payload.computedNights,declaredDuration:payload.declaredDuration,referrer:projection?.referrer??null,approvalLink:inbox.approval_link}:null,
  rows:projection?.rows??[],issues:persistedIssues(inbox),
  attempts:attempts.map(a=>({id:a.id,phase:a.phase,outcome:a.outcome,safeCode:a.safe_code,occurredAt:a.created_at.toISOString()}))}});
}
