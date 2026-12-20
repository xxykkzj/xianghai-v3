import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';
import { ApprovalCorrectionResponseSchema } from '@hms/contracts';
import * as reservationOrders from '../reservation-orders.js';
import { ApiFailure } from '../errors.js';
import type { ProviderApprovalEvent, ProviderApprovalForm } from '@hms/contracts/server';
import { syntheticApprovalForm, syntheticApprovalMapping, syntheticApprovalRows } from '../../../../packages/domain/test/helpers/approval-form.js';
import { createDevelopmentApplication } from '../dev-application.js';
import { asJson } from '../inventory-common.js';
import { approvalJson } from '../approval-common.js';
import { approvalResponse, persistedIssues } from '../approval-read.js';
import { acceptApprovalEvent, processApprovalInbox } from '../approval-processing.js';
const origin='http://127.0.0.1:5173',scopeId=randomUUID(),forms=new Map<string,ProviderApprovalForm>();
let app:Awaited<ReturnType<typeof createDevelopmentApplication>>;
beforeAll(async()=>{
 app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin,secureCookies:false,developmentKey:'synthetic-approval-session-key-32-bytes',outboxQueue:'test.outbox.'+randomUUID(),approvalQueue:'test.approval.'+randomUUID(),
  personalData:integrationPersonalDataConfig(),
  approvals:{scopeId,activeKeyVersion:'test',encryptionKeys:{test:Buffer.alloc(32,84)},fingerprintKey:Buffer.alloc(32,85),provider:{getInstance:async({instanceId})=>{const form=forms.get(instanceId);if(!form)throw new Error('SYNTHETIC_PROVIDER_UNAVAILABLE');return structuredClone(form);},listInstances:async()=>({instanceIds:[],nextCursor:null})}}});
 await app.runtime.db.insertInto('approval_mapping').values({id:randomUUID(),scope_id:scopeId,template_id:syntheticApprovalMapping.templateId,mapping:asJson(syntheticApprovalMapping),created_by:'00000000-0000-4000-8000-000000000001',updated_by:'00000000-0000-4000-8000-000000000001'}).execute();
});
afterAll(async()=>{await app?.close();});
function fixture(finalAction:ProviderApprovalForm['finalAction']='START'){
 const {form}=syntheticApprovalForm([{name:'合成审批访客',document:'',gender:'女',phone:''}]);form.instanceId=randomUUID();form.finalAction=finalAction;forms.set(form.instanceId,form);
 const event=(action:ProviderApprovalEvent['action']):ProviderApprovalEvent=>({scopeId,eventId:randomUUID(),messageId:randomUUID(),instanceId:form.instanceId,templateId:form.templateId,action,occurredAt:new Date().toISOString(),raw:{synthetic:true}});
 return {form,event};
}
function cell(form:ProviderApprovalForm,key:string,value:string){const rows=syntheticApprovalRows(form);rows[0]!.cells.find(entry=>entry.key===key)!.value=value;}
async function box(id:string){return app.runtime.db.selectFrom('approval_inbox').selectAll().where('id','=',id).executeTakeFirstOrThrow();}
async function attention(id:string){return app.runtime.db.selectFrom('outbox').selectAll().where('topic','=','approval.attention').where('payload','@>',asJson({approvalId:id})).execute();}
async function step(f:ReturnType<typeof fixture>,action:ProviderApprovalEvent['action'],finalAction:ProviderApprovalForm['finalAction']=action){f.form.finalAction=finalAction;const accepted=await acceptApprovalEvent(app.runtime,f.event(action));await processApprovalInbox(app.runtime,accepted.inboxId);return accepted.inboxId;}
it('[APR-01][APR-03][IDC-04] START and repeated intermediate updates stay waiting with protected source and zero attention',async()=>{
 const f=fixture(),document=['999999','20000101','001','1'].join('');cell(f.form,'document',document);cell(f.form,'gender','女');
 const id=await step(f,'START');
 for(const action of ['OTHER','AGREE','OTHER'] as const){await step(f,action,'OTHER');expect(await box(id)).toMatchObject({source_state:'RUNNING',processing_state:'RECEIVED',reservation_id:null,issues:[],claim_token:null,lease_until:null,normalized_revision_id:null});}
 const view=(await approvalResponse(app.runtime.db,app.runtime,id)).approval;expect(view.needsAttention).toBe(false);expect(view.allowedActions).not.toContain('CORRECT');expect(view.allowedActions).not.toContain('CREATE');expect(await attention(id)).toHaveLength(0);
 const current=await box(id),revision=await app.runtime.db.selectFrom('approval_payload_revision').selectAll().where('id','=',current.source_revision_id!).executeTakeFirstOrThrow();expect(revision.identity_fingerprints).toEqual([expect.objectContaining({hmac:app.runtime.personalData!.identity.fingerprint('CN_ID',document)})]);expect(JSON.stringify(revision)).not.toContain(document);
 expect(await app.runtime.db.selectFrom('approval_event').select('id').where('inbox_id','=',id).execute()).toHaveLength(4);
});
it('[APR-01][APR-03][APR-08] submission then intermediate then final agreement creates exactly one order and only genuine final issues',async()=>{
 const f=fixture(),id=await step(f,'START');await step(f,'OTHER');expect(await attention(id)).toHaveLength(0);
 await step(f,'AGREE');const created=await box(id);expect(created).toMatchObject({source_state:'AGREED',processing_state:'CREATED'});expect(created.reservation_id).not.toBeNull();
 const before=await attention(id);expect(before.every(entry=>JSON.stringify(entry.payload).includes('ROOM_SHORTAGE'))).toBe(true);
 await step(f,'OTHER','AGREE');await step(f,'AGREE');expect((await box(id)).reservation_id).toBe(created.reservation_id);expect(await attention(id)).toHaveLength(before.length);
 expect(await app.runtime.db.selectFrom('reservation_member').select('id').where('reservation_id','=',created.reservation_id!).execute()).toHaveLength(1);
});
it('[APR-01][APR-03] submission then intermediate then refusal terminates silently despite unfinished form fields',async()=>{
 const f=fixture();cell(f.form,'gender','');const id=await step(f,'START');await step(f,'OTHER');await step(f,'REFUSE');
 expect(await box(id)).toMatchObject({source_state:'REFUSED',processing_state:'IGNORED',reservation_id:null,issues:[],normalized_revision_id:null});expect(await attention(id)).toHaveLength(0);
 await step(f,'AGREE','REFUSE');expect(await box(id)).toMatchObject({source_state:'REFUSED',processing_state:'IGNORED',reservation_id:null,issues:[]});expect(await attention(id)).toHaveLength(0);
});
it('[APR-01][APR-03] final refusal corrects a prior agreement hint and an already persisted pre-fix AGREED source',async()=>{
 const f=fixture('REFUSE'),accepted=await acceptApprovalEvent(app.runtime,f.event('AGREE'));
 await app.runtime.db.updateTable('approval_inbox').set({source_state:'AGREED'}).where('id','=',accepted.inboxId).execute();
 await processApprovalInbox(app.runtime,accepted.inboxId);expect(await box(accepted.inboxId)).toMatchObject({source_state:'REFUSED',processing_state:'IGNORED',reservation_id:null,issues:[]});expect(await attention(accepted.inboxId)).toHaveLength(0);
});
it('[APR-04][NTF-01] receipt and repeat parsing do not resend unchanged issues after JSONB key and issue ordering changes',async()=>{
 const f=fixture('AGREE');cell(f.form,'name','');cell(f.form,'gender','');const id=await step(f,'AGREE');expect(await attention(id)).toHaveLength(1);
 await acceptApprovalEvent(app.runtime,f.event('OTHER'));expect(await attention(id)).toHaveLength(1);
 const previous=persistedIssues(await box(id));expect(previous).toHaveLength(2);await app.runtime.db.updateTable('approval_inbox').set({issues:approvalJson(previous.toReversed())}).where('id','=',id).execute();
 await processApprovalInbox(app.runtime,id);expect(await attention(id)).toHaveLength(1);expect(new Set(persistedIssues(await box(id)).map(issue=>issue.code))).toEqual(new Set(previous.map(issue=>issue.code)));
 cell(f.form,'phone','invalid-phone');await step(f,'OTHER','AGREE');expect(await attention(id)).toHaveLength(2);expect(persistedIssues(await box(id)).map(issue=>issue.code)).toContain('APPROVAL_PHONE_INVALID');
});
it('[APR-04][NTF-01] concurrent repeated final workers emit one attention for the same issues',async()=>{
 const f=fixture('AGREE');cell(f.form,'gender','');const {inboxId}=await acceptApprovalEvent(app.runtime,f.event('AGREE'));
 await Promise.all([processApprovalInbox(app.runtime,inboxId),processApprovalInbox(app.runtime,inboxId)]);await processApprovalInbox(app.runtime,inboxId);
 expect(await box(inboxId)).toMatchObject({source_state:'AGREED',processing_state:'NEEDS_ACTION',reservation_id:null});expect(await attention(inboxId)).toHaveLength(1);
});

it('[APR-03][APR-04] authoritative refusal clears prior actionable issues without producing another attention',async()=>{
 const f=fixture('AGREE');cell(f.form,'gender','');const id=await step(f,'AGREE');expect(await attention(id)).toHaveLength(1);
 await step(f,'OTHER','REFUSE');expect(await box(id)).toMatchObject({source_state:'REFUSED',processing_state:'IGNORED',reservation_id:null,issues:[],normalized_revision_id:null});expect(await attention(id)).toHaveLength(1);
});

it('[APR-01][APR-04] unmapped templates keep only ignored metadata without attention',async()=>{
 const f=fixture('AGREE');f.form.templateId='unmapped-'+randomUUID();const id=await step(f,'AGREE');
 expect(await box(id)).toMatchObject({processing_state:'IGNORED',reservation_id:null});expect(persistedIssues(await box(id))).toEqual([]);expect(await attention(id)).toHaveLength(0);expect(await app.runtime.db.selectFrom('approval_payload_revision').select('id').where('inbox_id','=',id).execute()).toHaveLength(0);
 await step(f,'OTHER','AGREE');expect(await attention(id)).toHaveLength(0);
});
it('[APR-01][APR-04][NTF-01] unchanged provider fetch failure is actionable once until its condition changes',async()=>{
 const f=fixture('AGREE'),{inboxId}=await acceptApprovalEvent(app.runtime,f.event('AGREE'));forms.delete(f.form.instanceId);
 await processApprovalInbox(app.runtime,inboxId);expect(await box(inboxId)).toMatchObject({processing_state:'NEEDS_ACTION',reservation_id:null});expect(await attention(inboxId)).toHaveLength(1);
 await processApprovalInbox(app.runtime,inboxId);expect(await attention(inboxId)).toHaveLength(1);forms.set(f.form.instanceId,f.form);
});

it('[APR-03][APR-04] a new source event prevents correction and creation from the previous approved snapshot before FETCH',async()=>{
 const f=fixture('AGREE');cell(f.form,'gender','');const id=await step(f,'AGREE');
 const login=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId:'00000000-0000-4000-8000-000000000002'}});expect(login.statusCode).toBe(201);
 const cookie=login.cookies.map(entry=>`${entry.name}=${entry.value}`).join('; '),csrf=login.json<{csrfToken:string}>().csrfToken;
 const write=(url:string,payload:object,method:'POST'|'PUT'='POST')=>app.app.inject({method,url:'/api'+url,payload,headers:{cookie,origin,'x-csrf-token':csrf,'idempotency-key':randomUUID()}});
 f.form.finalAction='REFUSE';await acceptApprovalEvent(app.runtime,f.event('REFUSE'));
 const pending=await box(id),created=await write(`/approvals/${id}/correction-drafts`,{draftId:randomUUID(),expectedInboxVersion:pending.version});
 if(created.statusCode===201){
  const draft=ApprovalCorrectionResponseSchema.parse(created.json());
  const saved=await write(`/approval-correction-drafts/${draft.draft.id}`,{expectedInboxVersion:draft.draft.inboxVersion,expectedDraftVersion:draft.draft.version,payload:{...draft.draft.payload,rows:draft.draft.payload.rows.map(row=>({rowId:row.rowId,name:row.name,gender:'FEMALE',phone:row.phone,document:{action:'KEEP'}}))}},'PUT');expect(saved.statusCode,saved.body).toBe(200);
  const ready=ApprovalCorrectionResponseSchema.parse(saved.json()),result=await write(`/approvals/${id}/create-reservation`,{expectedInboxVersion:ready.draft.inboxVersion,draftId:ready.draft.id,draftVersion:ready.draft.version});
  expect(result.statusCode,'A new source event must prevent creating from the superseded approved snapshot').toBe(409);
 }
 expect(created.statusCode,created.body).toBe(409);expect(await box(id)).toMatchObject({source_state:'RUNNING',reservation_id:null});
 const summary=(await approvalResponse(app.runtime.db,app.runtime,id)).approval;expect(summary.allowedActions).not.toContain('CORRECT');expect(summary.allowedActions).not.toContain('CREATE');
 await processApprovalInbox(app.runtime,id);expect(await box(id)).toMatchObject({source_state:'REFUSED',processing_state:'IGNORED',reservation_id:null});
});
it('[APR-03][APR-08] PARSE after a new event fetches current details instead of creating from cached approved RAW',async()=>{
 const f=fixture('AGREE'),create=vi.spyOn(reservationOrders,'createApprovalReservation').mockRejectedValueOnce(new ApiFailure(409,'IDENTITY_CONFLICT'));
 let id:string;try{id=await step(f,'AGREE');}finally{create.mockRestore();}
 expect(await box(id)).toMatchObject({source_state:'AGREED',processing_state:'NEEDS_ACTION',reservation_id:null});
 f.form.finalAction='REFUSE';await acceptApprovalEvent(app.runtime,f.event('OTHER'));
 const getInstance=vi.spyOn(app.runtime.approvals!.provider,'getInstance');
 try{await processApprovalInbox(app.runtime,id,'PARSE');expect(await box(id)).toMatchObject({source_state:'REFUSED',processing_state:'IGNORED',reservation_id:null});expect(getInstance).toHaveBeenCalledOnce();}finally{getInstance.mockRestore();}
});
it('[APR-07][APR-08] late hints cannot downgrade CREATED or reopen a permanent revocation',async()=>{
 const f=fixture('AGREE'),id=await step(f,'AGREE'),original=await box(id);expect(original.reservation_id).not.toBeNull();
 await acceptApprovalEvent(app.runtime,f.event('REFUSE'));await processApprovalInbox(app.runtime,id);expect(await box(id)).toMatchObject({processing_state:'CREATED',reservation_id:original.reservation_id,source_state:'AGREED'});
 await acceptApprovalEvent(app.runtime,f.event('REVOKE'));const revoked=await box(id);await acceptApprovalEvent(app.runtime,f.event('AGREE'));await processApprovalInbox(app.runtime,id,'PARSE');
 expect(await box(id)).toMatchObject({processing_state:'CREATED',reservation_id:original.reservation_id,source_state:'REVOKED',revoked_at:revoked.revoked_at});
});
