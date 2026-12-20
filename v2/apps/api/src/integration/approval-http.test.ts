import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { ApprovalResponseSchema, ApprovalCorrectionResponseSchema, ApprovalOperationReceiptSchema, ApprovalBackfillResponseSchema, ReservationResponseSchema, ReservationsResponseSchema } from '@hms/contracts';
import type { ProviderApprovalEvent, ProviderApprovalForm, ApprovalProvider } from '@hms/contracts/server';
import { syntheticApprovalForm, syntheticApprovalMapping } from '../../../../packages/domain/test/helpers/approval-form.js';
import { createDevelopmentApplication } from '../dev-application.js';
import { acceptApprovalEvent, processApprovalInbox } from '../approval-processing.js';
import { processApprovalBackfill } from '../approval-backfills.js';
import { asJson } from '../inventory-common.js';
import { staff, type Identity } from './team-test-fixtures.js';
const origin='http://127.0.0.1:5173',scopeId=randomUUID(),mappingId=randomUUID(),forms=new Map<string,ProviderApprovalForm>();
let app:Awaited<ReturnType<typeof createDevelopmentApplication>>,admin:Identity,front:Identity,cleaner:Identity;
let listInstances:ApprovalProvider['listInstances']=async()=>({instanceIds:[],nextCursor:null});
beforeAll(async()=>{
 app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin,secureCookies:false,developmentKey:'synthetic-approval-http-session-key',outboxQueue:'test.outbox.'+randomUUID(),approvalQueue:'test.approval.'+randomUUID(),personalData:integrationPersonalDataConfig(),approvals:{scopeId,activeKeyVersion:'test',encryptionKeys:{test:Buffer.alloc(32,84)},fingerprintKey:Buffer.alloc(32,85),provider:{getInstance:async({instanceId})=>{const form=forms.get(instanceId);if(!form)throw new Error('SYNTHETIC_PROVIDER_UNAVAILABLE');return form;},listInstances:input=>listInstances(input)}}});
 await app.runtime.db.insertInto('approval_mapping').values({id:mappingId,scope_id:scopeId,template_id:syntheticApprovalMapping.templateId,mapping:asJson(syntheticApprovalMapping),created_by:staff.admin,updated_by:staff.admin}).execute();
 admin=await login(staff.admin);front=await login(staff.front);cleaner=await login(staff.cleaner);
});
afterAll(async()=>{await app?.close();});
async function login(id:string){const r=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId:id}});expect(r.statusCode,r.body).toBe(201);return{cookie:r.cookies.map(c=>`${c.name}=${c.value}`).join('; '),csrf:r.json<{csrfToken:string}>().csrfToken};}
function read(url:string,who=front){return app.app.inject({url:'/api'+url,headers:{cookie:who.cookie}});}
function write(url:string,payload:object,who=front,method:'POST'|'PUT'='POST',key:string=randomUUID()){return app.app.inject({method,url:'/api'+url,payload,headers:{cookie:who.cookie,origin,'x-csrf-token':who.csrf,'idempotency-key':key}});}
async function fixture(invalid=true){const {form}=syntheticApprovalForm([{name:'合成审批甲',document:'',gender:'男',phone:''},{name:'合成审批乙',document:'',gender:invalid?'':'女',phone:''}]);form.instanceId=randomUUID();forms.set(form.instanceId,form);const event:ProviderApprovalEvent={scopeId,eventId:randomUUID(),messageId:randomUUID(),instanceId:form.instanceId,templateId:form.templateId,action:'AGREE',occurredAt:new Date().toISOString(),raw:{synthetic:true}};const accepted=await acceptApprovalEvent(app.runtime,event);await processApprovalInbox(app.runtime,accepted.inboxId);const r=await read('/approvals/'+accepted.inboxId);expect(r.statusCode,r.body).toBe(200);return{event,form,approval:ApprovalResponseSchema.parse(r.json()).approval};}
async function draft(inbox:Awaited<ReturnType<typeof fixture>>['approval']){const r=await write(`/approvals/${inbox.id}/correction-drafts`,{draftId:randomUUID(),expectedInboxVersion:inbox.version});expect(r.statusCode,r.body).toBe(201);return ApprovalCorrectionResponseSchema.parse(r.json());}
function fixedPayload(d:Awaited<ReturnType<typeof draft>>){return{...d.draft.payload,rows:d.draft.payload.rows.map((row,i)=>({rowId:row.rowId,name:row.name,gender:i?'FEMALE':'MALE',phone:row.phone,document:{action:'KEEP'}}))};}
describe('APR-03 APR-04 APR-07 approvals actual HTTP',()=>{
 it('APR-04 APR-05 corrected complete roster creates once, re-login restores safe receipt, no room is allocated',async()=>{
  const {approval}=await fixture(),d=await draft(approval),key=randomUUID();
  const saved=await write(`/approval-correction-drafts/${d.draft.id}`,{expectedInboxVersion:d.draft.inboxVersion,expectedDraftVersion:d.draft.version,payload:fixedPayload(d)},front,'PUT');expect(saved.statusCode,saved.body).toBe(200);const ready=ApprovalCorrectionResponseSchema.parse(saved.json());expect(ready.canCreate).toBe(true);
  const audit=await app.runtime.db.selectFrom('audit_event').selectAll().where('action','=','approval.correction.saved').where('entity_id','=',d.draft.id).execute();expect(audit).toHaveLength(1);expect(audit[0]?.before_after).toMatchObject({before:{version:1,rowCount:2},after:{version:2,rowCount:2,rowIds:d.draft.payload.rows.map(row=>row.rowId)}});expect(JSON.stringify(audit[0]?.before_after)).not.toContain('合成审批甲');
  const payload={expectedInboxVersion:ready.draft.inboxVersion,draftId:ready.draft.id,draftVersion:ready.draft.version},url=`/approvals/${approval.id}/create-reservation`;
  const result=await write(url,payload,front,'POST',key);expect(result.statusCode,result.body).toBe(201);const linked=ApprovalResponseSchema.parse(result.json()).approval;expect(linked.rows).toHaveLength(2);expect(linked.reservation).not.toBeNull();
  const replay=await write(url,payload,front,'POST',key);expect(replay.json()).toEqual(result.json());expect((await write(url,payload)).statusCode).toBe(200);
  const refreshed=await login(staff.front),receipt=await read('/approvals/operations/'+key,refreshed);expect(receipt.statusCode,receipt.body).toBe(200);expect(ApprovalOperationReceiptSchema.parse(receipt.json())).toMatchObject({state:'COMPLETED',status:201,body:result.json()});
  expect((await read('/approvals/operations/'+key,admin)).json()).toEqual({state:'NOT_FOUND'});expect((await read('/approvals/'+approval.id,cleaner)).statusCode).toBe(403);
  expect(await app.runtime.db.selectFrom('room_stay').select('id').where('reservation_id','=',linked.reservation!.id).execute()).toHaveLength(0);
  expect(await app.runtime.db.selectFrom('audit_event').select('id').where('action','=','reservation.created.from_approval').where('entity_id','=',linked.reservation!.id).execute()).toHaveLength(1);
 });
 it('APR-04 a source revision arriving after a correction draft rejects stale save without replacing either source or draft',async()=>{
  const {approval,event}=await fixture(),d=await draft(approval);await acceptApprovalEvent(app.runtime,{...event,eventId:randomUUID()});
  const r=await write(`/approval-correction-drafts/${d.draft.id}`,{expectedInboxVersion:d.draft.inboxVersion,expectedDraftVersion:d.draft.version,payload:fixedPayload(d)},front,'PUT');expect(r.statusCode,r.body).toBe(409);expect(r.json()).toMatchObject({code:'STALE_VERSION'});
  expect(ApprovalCorrectionResponseSchema.parse((await read('/approval-correction-drafts/'+d.draft.id)).json()).draft.version).toBe(d.draft.version);
 });
 it('APR-07 revocation after creation preserves detail and paginated list provenance beyond 200 orders',async()=>{
  const {approval,event}=await fixture(false);
  expect(approval.reservation).not.toBeNull();
  const reservationId=approval.reservation!.id;
  // These independent synthetic orders force the approval outside the first UUID-ordered page.
  const olderIds=Array.from({length:201},(_,index)=>`00000000-0000-4000-8000-${(0xa70000+index).toString(16).padStart(12,'0')}`);
  expect(olderIds.every(id=>id<reservationId)).toBe(true);
  await app.runtime.db.insertInto('reservation').values(olderIds.map(id=>({id,reference:`SYNTH-APR-PAGE-${id}`,source:'FRONT_DESK' as const,mode:'ROOM_BLOCK' as const,during:sql<string>`daterange('2026-10-01','2026-10-02','[)')`,created_by:staff.front}))).execute();
  try {
   const link=`https://aflow.dingtalk.com/dingtalk/mobile/homepage.htm?corpid=synthetic-corp&procInstId=${event.instanceId}#approval`;
   await acceptApprovalEvent(app.runtime,{...event,eventId:randomUUID(),action:'REVOKE',approvalLink:link,corpId:'synthetic-corp'});
   const revokedResponse=await read('/approvals/'+approval.id);
   expect(revokedResponse.statusCode,revokedResponse.body).toBe(200);
   const revoked=ApprovalResponseSchema.parse(revokedResponse.json()).approval;
   expect(revoked.processingState).toBe('CREATED');
   expect(revoked.source.state).toBe('REVOKED');
   expect(revoked.reservation).toEqual(approval.reservation);
   expect(revoked.issues.map(issue=>issue.code)).toContain('SOURCE_REVOKED');
   const expected={inboxId:approval.id,instanceReference:event.instanceId,sourceState:'REVOKED',revokedAt:expect.any(String),approvalLink:link};
   const detailResponse=await read('/reservations/'+reservationId);
   expect(detailResponse.statusCode,detailResponse.body).toBe(200);
   expect(ReservationResponseSchema.parse(detailResponse.json()).reservation.approval).toEqual(expected);
   const firstResponse=await read('/reservations');
   expect(firstResponse.statusCode,firstResponse.body).toBe(200);
   const first=ReservationsResponseSchema.parse(firstResponse.json());
   expect(first.reservations).toHaveLength(200);
   expect(first.nextCursor).not.toBeNull();
   expect(first.reservations.some(row=>row.id===reservationId)).toBe(false);
   const {count}=await app.runtime.db.selectFrom('reservation').select(sql<number>`count(*)::int`.as('count')).executeTakeFirstOrThrow();
   const seenIds=new Set(first.reservations.map(row=>row.id));
   let page=first,target=first.reservations.find(row=>row.id===reservationId);
   for(let remaining=Math.ceil(count/200);!target&&page.nextCursor!==null&&remaining>0;remaining--){
    const after=page.nextCursor;
    const response=await read('/reservations?after='+encodeURIComponent(after));
    expect(response.statusCode,response.body).toBe(200);
    page=ReservationsResponseSchema.parse(response.json());
    for(const row of page.reservations){
     expect(row.id>after).toBe(true);
     expect(seenIds.has(row.id)).toBe(false);
     seenIds.add(row.id);
    }
    target=page.reservations.find(row=>row.id===reservationId);
   }
   expect(target,'The revoked approval order must remain available through cursor pagination').toBeDefined();
   expect(target?.approval).toEqual(expected);
   expect((await app.runtime.db.selectFrom('reservation').select('status').where('id','=',reservationId).executeTakeFirstOrThrow()).status).toBe('ACTIVE');
  } finally {
   await app.runtime.db.deleteFrom('reservation').where('id','in',olderIds).execute();
  }
 });
 it('APR-04 INV-H queue failure on corrected create rolls back order, member rows and draft consumption; same key can retry',async()=>{
  const {approval}=await fixture(),d=await draft(approval);const saved=await write(`/approval-correction-drafts/${d.draft.id}`,{expectedInboxVersion:d.draft.inboxVersion,expectedDraftVersion:d.draft.version,payload:fixedPayload(d)},front,'PUT');const ready=ApprovalCorrectionResponseSchema.parse(saved.json()),key=randomUUID(),payload={expectedInboxVersion:ready.draft.inboxVersion,draftId:ready.draft.id,draftVersion:ready.draft.version};
  const send=vi.spyOn(app.runtime.boss,'send').mockRejectedValueOnce(new Error('SYNTHETIC_QUEUE_FAILURE'));try{expect((await write(`/approvals/${approval.id}/create-reservation`,payload,front,'POST',key)).statusCode).toBe(500);expect(send).toHaveBeenCalled();}finally{send.mockRestore();}
  expect((await app.runtime.db.selectFrom('approval_inbox').select('reservation_id').where('id','=',approval.id).executeTakeFirstOrThrow()).reservation_id).toBeNull();expect((await app.runtime.db.selectFrom('approval_correction_draft').select('consumed_at').where('id','=',d.draft.id).executeTakeFirstOrThrow()).consumed_at).toBeNull();
  expect(await app.runtime.db.selectFrom('reservation_member').select('id').where('id','in',d.draft.payload.rows.map(row=>row.rowId)).execute()).toHaveLength(0);expect((await write(`/approvals/${approval.id}/create-reservation`,payload,front,'POST',key)).statusCode).toBe(201);
 });
 it('APR-04 rejects an unknown source row with a safe conflict instead of a server error',async()=>{
  const {approval}=await fixture(),d=await draft(approval),payload=fixedPayload(d);payload.rows[0]!.rowId=randomUUID();const r=await write(`/approval-correction-drafts/${d.draft.id}`,{expectedInboxVersion:d.draft.inboxVersion,expectedDraftVersion:d.draft.version,payload},front,'PUT');expect(r.statusCode,r.body).toBe(409);expect(r.json()).toMatchObject({code:'APPROVAL_DRAFT_STALE'});
 });
 it('APR-06 APR-07 stores only the official source link tied to this instance and retains it after revocation',async()=>{
  const {event,form,approval}=await fixture();const link=`https://aflow.dingtalk.com/dingtalk/mobile/homepage.htm?corpid=synthetic-corp&procInstId=${event.instanceId}#approval`;
  await acceptApprovalEvent(app.runtime,{...event,eventId:randomUUID(),corpId:'synthetic-corp',approvalLink:link});form.approvalLink=link;form.corpId='synthetic-corp';await processApprovalInbox(app.runtime,approval.id);
  const detail=ApprovalResponseSchema.parse((await read('/approvals/'+approval.id)).json()).approval;expect(detail.parsed?.approvalLink).toBe(link);await acceptApprovalEvent(app.runtime,{...event,eventId:randomUUID(),action:'REVOKE',approvalLink:link+'&access_token=synthetic-secret',corpId:'synthetic-corp'});const revoked=ApprovalResponseSchema.parse((await read('/approvals/'+approval.id)).json()).approval;expect(revoked.parsed?.approvalLink).toBe(link);expect(revoked.source.state).toBe('REVOKED');
 });
 it('APR-04 mapping version changes make an old corrected draft non-creatable without consuming it',async()=>{
  const {approval}=await fixture(),d=await draft(approval);const mapping=await app.runtime.db.selectFrom('approval_mapping').selectAll().where('id','=',mappingId).executeTakeFirstOrThrow();const changed=await write('/approval-mappings/'+mappingId,{expectedVersion:mapping.version,mapping:syntheticApprovalMapping},admin,'PUT');expect(changed.statusCode,changed.body).toBe(200);
  const r=await write(`/approval-correction-drafts/${d.draft.id}`,{expectedInboxVersion:d.draft.inboxVersion,expectedDraftVersion:d.draft.version,payload:fixedPayload(d)},front,'PUT');expect(r.statusCode,r.body).toBe(409);expect(r.json()).toMatchObject({code:'APPROVAL_DRAFT_STALE'});expect((await app.runtime.db.selectFrom('approval_correction_draft').select('consumed_at').where('id','=',d.draft.id).executeTakeFirstOrThrow()).consumed_at).toBeNull();
 });
 it('APR-04 two independently owned correction drafts race to one original reservation without overwriting each other',async()=>{
  const {approval}=await fixture(),frontDraft=await draft(approval);const created=await write(`/approvals/${approval.id}/correction-drafts`,{draftId:randomUUID(),expectedInboxVersion:approval.version},admin);expect(created.statusCode,created.body).toBe(201);const adminDraft=ApprovalCorrectionResponseSchema.parse(created.json());
  const pairs=[{who:front,d:frontDraft},{who:admin,d:adminDraft}];const ready=await Promise.all(pairs.map(async pair=>{const saved=await write(`/approval-correction-drafts/${pair.d.draft.id}`,{expectedInboxVersion:pair.d.draft.inboxVersion,expectedDraftVersion:pair.d.draft.version,payload:fixedPayload(pair.d)},pair.who,'PUT');expect(saved.statusCode,saved.body).toBe(200);return{who:pair.who,d:ApprovalCorrectionResponseSchema.parse(saved.json()).draft};}));
  const results=await Promise.all(ready.map(pair=>write(`/approvals/${approval.id}/create-reservation`,{expectedInboxVersion:pair.d.inboxVersion,draftId:pair.d.id,draftVersion:pair.d.version},pair.who)));expect(results.map(r=>r.statusCode).sort()).toEqual([200,201]);const ids=results.map(r=>ApprovalResponseSchema.parse(r.json()).approval.reservation!.id);expect(new Set(ids).size).toBe(1);expect(await app.runtime.db.selectFrom('reservation_member').select('id').where('reservation_id','=',ids[0]!).execute()).toHaveLength(2);
 });
 it('APR-04 IAM-02 completed receipts and same-key retries recheck the current employee role',async()=>{
  const {approval}=await fixture(),key=randomUUID(),input={draftId:randomUUID(),expectedInboxVersion:approval.version},url=`/approvals/${approval.id}/correction-drafts`;expect((await write(url,input,front,'POST',key)).statusCode).toBe(201);
  try{const revoke=await write('/staff/'+staff.front+'/access',{roles:['HOUSEKEEPING'],enabled:true},admin,'PUT');expect(revoke.statusCode,revoke.body).toBe(200);expect((await read('/approvals/operations/'+key,front)).statusCode).toBe(403);expect((await write(url,input,front,'POST',key)).statusCode).toBe(403);}finally{expect((await write('/staff/'+staff.front+'/access',{roles:['FRONT_DESK'],enabled:true},admin,'PUT')).statusCode).toBe(200);}
 });
 it('APR-08 backfill cursor commits only completed pages and replays a failed page without duplicate business inboxes',async()=>{
  const one=await fixture(),two=await fixture();let pageTwoFails=true,calls=0;listInstances=async({cursor})=>{calls++;if(cursor===null)return{instanceIds:[one.event.instanceId],nextCursor:'synthetic-next-page'};if(pageTwoFails)throw new Error('SYNTHETIC_PAGE_FAILURE');return{instanceIds:[two.event.instanceId],nextCursor:null};};
  const response=await write('/approval-backfills',{from:'2026-10-01T00:00:00Z',to:'2026-10-04T00:00:00Z'},admin);expect(response.statusCode,response.body).toBe(202);const id=ApprovalBackfillResponseSchema.parse(response.json()).backfill.id;
  await expect(processApprovalBackfill(app.runtime,id)).rejects.toThrow('APPROVAL_BACKFILL_RETRY');const failed=ApprovalBackfillResponseSchema.parse((await read('/approval-backfills/'+id,admin)).json()).backfill;expect(failed).toMatchObject({state:'FAILED',scanned:1,accepted:1});
  const row=await app.runtime.db.selectFrom('approval_backfill').selectAll().where('id','=',id).executeTakeFirstOrThrow();expect(JSON.stringify(row.cursor_encrypted)).not.toContain('synthetic-next-page');pageTwoFails=false;await processApprovalBackfill(app.runtime,id);expect(calls).toBe(3);expect(ApprovalBackfillResponseSchema.parse((await read('/approval-backfills/'+id,admin)).json()).backfill).toMatchObject({state:'COMPLETED',scanned:2,accepted:2});
  expect(await app.runtime.db.selectFrom('approval_inbox').select('id').where('scope_id','=',scopeId).where('instance_id','in',[one.event.instanceId,two.event.instanceId]).execute()).toHaveLength(2);listInstances=async()=>({instanceIds:[],nextCursor:null});
 });
});
