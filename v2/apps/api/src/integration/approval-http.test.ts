import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { CardBatchListSchema, CardBatchResponseSchema, ApprovalResponseSchema, ApprovalsResponseSchema, ApprovalCorrectionResponseSchema, ApprovalOperationReceiptSchema, ApprovalBackfillResponseSchema, ReservationResponseSchema, ReservationsResponseSchema } from '@hms/contracts';
import type { ProviderApprovalEvent, ProviderApprovalForm, ApprovalProvider } from '@hms/contracts/server';
import { businessDateAt } from '@hms/domain';
import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { syntheticApprovalForm, syntheticApprovalMapping } from '../../../../packages/domain/test/helpers/approval-form.js';
import { createDevelopmentApplication } from '../dev-application.js';
import { acceptApprovalEvent, processApprovalInbox } from '../approval-processing.js';
import { backfillApprovalTotals, processApprovalBackfill } from '../approval-backfills.js';
import { loadApprovalPayload, saveApprovalRevision } from '../approval-common.js';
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
it('only administrators can read Stream status, including when no adapter is configured', async () => {
 expect((await read('/approval-stream-status', front)).statusCode).toBe(403);
 const response = await read('/approval-stream-status', admin);
 expect(response.statusCode).toBe(200);
 expect(response.json()).toEqual({ state: 'UNCONFIGURED', reason: null, lastEventAt: null });
});
async function login(id:string){const r=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId:id}});expect(r.statusCode,r.body).toBe(201);return{cookie:r.cookies.map(c=>`${c.name}=${c.value}`).join('; '),csrf:r.json<{csrfToken:string}>().csrfToken};}
function read(url:string,who=front){return app.app.inject({url:'/api'+url,headers:{cookie:who.cookie}});}
function write(url:string,payload:object,who=front,method:'POST'|'PUT'='POST',key:string=randomUUID()){return app.app.inject({method,url:'/api'+url,payload,headers:{cookie:who.cookie,origin,'x-csrf-token':who.csrf,'idempotency-key':key}});}
async function fixture(invalid=true){const {form}=syntheticApprovalForm([{name:'合成审批甲',document:'',gender:'男',phone:''},{name:'合成审批乙',document:'',gender:invalid?'':'女',phone:''}]);form.instanceId=randomUUID();forms.set(form.instanceId,form);const event:ProviderApprovalEvent={scopeId,eventId:randomUUID(),messageId:randomUUID(),instanceId:form.instanceId,templateId:form.templateId,action:'AGREE',occurredAt:new Date().toISOString(),raw:{synthetic:true}};const accepted=await acceptApprovalEvent(app.runtime,event);await processApprovalInbox(app.runtime,accepted.inboxId);const r=await read('/approvals/'+accepted.inboxId);expect(r.statusCode,r.body).toBe(200);return{event,form,approval:ApprovalResponseSchema.parse(r.json()).approval};}
async function draft(inbox:Awaited<ReturnType<typeof fixture>>['approval']){const r=await write(`/approvals/${inbox.id}/correction-drafts`,{draftId:randomUUID(),expectedInboxVersion:inbox.version});expect(r.statusCode,r.body).toBe(201);return ApprovalCorrectionResponseSchema.parse(r.json());}
function fixedPayload(d:Awaited<ReturnType<typeof draft>>){return{...d.draft.payload,rows:d.draft.payload.rows.map((row,i)=>({rowId:row.rowId,name:row.name,gender:i?'FEMALE':'MALE',phone:row.phone,document:{action:'KEEP'}}))};}
function seenProgress(approval:Awaited<ReturnType<typeof fixture>>['approval']){
 const {total,registered}=approval.progress!;
 return {expectedApprovalProgress:{version:approval.version,total,registered,batchCount:approval.batches!.length}};
}
async function attachLegacyReservation(inboxId:string){
 const id=randomUUID(),reference='SYNTH-LEGACY-'+id;
 await app.runtime.db.insertInto('reservation').values({id,reference,source:'DINGTALK',mode:'PERSON',during:'[2026-10-03,2026-10-05)',created_by:null}).execute();
 await app.runtime.db.updateTable('approval_inbox').set({reservation_id:id,processing_state:'CREATED'}).where('id','=',inboxId).execute();
 return {id,reference};
}
describe('APR-03 APR-04 APR-07 approvals actual HTTP',()=>{
 it('APR-04 APR-05 corrected roster stays a draft, re-login restores safe receipt, no room is allocated',async()=>{
  const {approval}=await fixture(),d=await draft(approval),key=randomUUID();
  const saved=await write(`/approval-correction-drafts/${d.draft.id}`,{expectedInboxVersion:d.draft.inboxVersion,expectedDraftVersion:d.draft.version,payload:fixedPayload(d)},front,'PUT',key);expect(saved.statusCode,saved.body).toBe(200);const ready=ApprovalCorrectionResponseSchema.parse(saved.json());expect(ready.canCreate).toBe(true);
  const audit=await app.runtime.db.selectFrom('audit_event').selectAll().where('action','=','approval.correction.saved').where('entity_id','=',d.draft.id).execute();expect(audit).toHaveLength(1);expect(audit[0]?.before_after).toMatchObject({before:{version:1,rowCount:2},after:{version:2,rowCount:2,rowIds:d.draft.payload.rows.map(row=>row.rowId)}});expect(JSON.stringify(audit[0]?.before_after)).not.toContain('合成审批甲');
  const receipt=await read('/approvals/operations/'+key,await login(staff.front));
  expect(ApprovalOperationReceiptSchema.parse(receipt.json())).toMatchObject({state:'COMPLETED',status:200,body:ready});
  expect((await read('/approvals/operations/'+key,admin)).json()).toEqual({state:'NOT_FOUND'});
  expect((await read('/approvals/'+approval.id,cleaner)).statusCode).toBe(403);
 });
 it('APR-04 a source revision arriving after a correction draft rejects stale save without replacing either source or draft',async()=>{
  const {approval,event}=await fixture(),d=await draft(approval);await acceptApprovalEvent(app.runtime,{...event,eventId:randomUUID()});
  const r=await write(`/approval-correction-drafts/${d.draft.id}`,{expectedInboxVersion:d.draft.inboxVersion,expectedDraftVersion:d.draft.version,payload:fixedPayload(d)},front,'PUT');expect(r.statusCode,r.body).toBe(409);expect(r.json()).toMatchObject({code:'STALE_VERSION'});
  expect(ApprovalCorrectionResponseSchema.parse((await read('/approval-correction-drafts/'+d.draft.id)).json()).draft.version).toBe(d.draft.version);
 });
 it('APR-07 revocation after creation preserves detail and paginated list provenance beyond 200 orders',async()=>{
  const {approval,event}=await fixture(false);
  const {id:reservationId,reference}=await attachLegacyReservation(approval.id);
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
   expect(revoked.reservation).toEqual({id:reservationId,reference});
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
 it('LED-08 old receipts remain readable without offering retired actions',async()=>{
  const {approval}=await fixture(false),key=randomUUID();
  const response=asJson({approval:{...approval,allowedActions:['RETRY_FETCH','CREATE','RECOMMEND']}});
  await app.runtime.db.insertInto('idempotency').values({actor_id:staff.front,operation:'approval.retry:'+approval.id,key,
   request_hash:app.runtime.approvals!.vault.fingerprint({key}),response,status_code:202}).execute();
  const receipt=await read('/approvals/operations/'+key);
  expect(receipt.statusCode,receipt.body).toBe(200);
  expect(receipt.json()).toMatchObject({body:{approval:{allowedActions:['RETRY_FETCH']}}});
  expect((await app.runtime.db.selectFrom('idempotency').select('response').where('key','=',key).executeTakeFirstOrThrow()).response).toEqual(response);
 });
 it('LED-08 两桌从同一审批带入剩余两人，分选不同房也只有一桌能按旧进度登记',async()=>{
  const {approval}=await fixture(false);
  const building=randomUUID(),floor=randomUUID(),type=randomUUID(),rooms=[randomUUID(),randomUUID()];
  await app.runtime.db.transaction().execute(async db=>{
   await db.insertInto('building').values({id:building,name:syntheticLabel(building),key_mode:'MANUAL'}).execute();
   await db.insertInto('floor').values({id:floor,building_id:building,name:syntheticLabel(floor)}).execute();
   await db.insertInto('room_type').values({id:type,name:syntheticLabel(type),default_bed_count:2,gender_policy:'MALE'}).execute();
   for(const roomId of rooms){
    await db.insertInto('room').values({id:roomId,building_id:building,floor_id:floor,room_type_id:type,number:syntheticLabel(roomId),kind:'GUEST'}).execute();
    await db.insertInto('bed').values(['甲','乙'].map(label=>({id:randomUUID(),room_id:roomId,label}))).execute();
   }
  });
  const input={recipientName:'合成并发登记',approvalInboxId:approval.id,...seenProgress(approval),headcount:2,
   cardCount:1,purpose:'GUEST',expiresOn:businessDateAt(new Date(Date.now()+86400000))};
  const replies=await Promise.all(rooms.map((roomId,i)=>write('/card-batches',{...input,rooms:[{roomId,gender:'MALE'}]},i?admin:front)));
  expect(replies.map(reply=>reply.statusCode).sort()).toEqual([201,409]);
  expect(replies.find(reply=>reply.statusCode===409)!.json()).toMatchObject({
   code:'APPROVAL_PROGRESS_STALE',message:expect.stringContaining('刷新'),
   details:{fields:[{message:expect.stringContaining('已办 2 人 / 共 2 人')}]},
  });
  const current=ApprovalResponseSchema.parse((await read('/approvals/'+approval.id)).json()).approval;
  expect(current.progress).toEqual({registered:2,total:2,remaining:0});
  expect(current.batches).toHaveLength(1);
  expect(await app.runtime.db.selectFrom('room_stay').select('id').where('room_id','in',rooms).execute()).toHaveLength(1);
 });
 it('LED-08 registers multiple batches against one approval and flags outstanding cards on revocation',async()=>{
  const {approval,event}=await fixture(false);
  const detail=async()=>ApprovalResponseSchema.parse((await read('/approvals/'+approval.id)).json()).approval;
  expect(approval.reservation).toBeNull();
  expect(approval.progress).toEqual({registered:0,total:2,remaining:2});
  const counts=()=>app.runtime.db.selectFrom('approval_inbox').select(['effective_total','registered_count'])
   .where('id','=',approval.id).executeTakeFirstOrThrow();
  expect(await counts()).toEqual({effective_total:2,registered_count:0});
  expect(approval.needsAttention).toBe(true);
  expect(approval.allowedActions).toContain('REGISTER');
  expect(approval.registration).toMatchObject({recipientName:'合成代提人',arrivalOn:'2026-10-03',departureOn:'2026-10-05',expiresOn:'2026-10-04'});
  const recipientName='合成带入'+randomUUID().slice(0,8);
  const input={recipientName,approvalInboxId:approval.id,headcount:1,cardCount:2,purpose:'VISITOR',
   arrivalOn:'2099-11-01',departureOn:'2099-11-03',expiresOn:'2099-11-02',teamName:'合成团队',remarks:'前台已修改'};
  const initial={...input,...seenProgress(approval)};
  expect((await write('/card-batches',initial,cleaner)).statusCode).toBe(403);
  expect((await write('/card-batches',input)).json()).toMatchObject({code:'APPROVAL_PROGRESS_STALE'});
  const key=randomUUID(),first=await write('/card-batches',initial,front,'POST',key);
  expect(first.statusCode,first.body).toBe(201);
  const batch=CardBatchResponseSchema.parse(first.json()).batch;
  expect(batch).toMatchObject({...input,approvalRevoked:false});
  expect((await write('/card-batches',initial,front,'POST',key)).json()).toEqual(first.json());
  expect((await detail()).progress).toEqual({registered:1,total:2,remaining:1});
  expect((await detail()).needsAttention).toBe(true);
  expect(await counts()).toEqual({effective_total:2,registered_count:1});
  for (const headcount of [null,2,1]) {
   await app.runtime.db.updateTable('card_batch').set({headcount}).where('id','=',batch.id).execute();
   expect(await counts()).toEqual({effective_total:2,registered_count:headcount});
   const updated=await detail();
   expect(updated.progress?.remaining).toBe(headcount===null?null:2-headcount);
   expect(updated.needsAttention).toBe(headcount===null||headcount<2);
  }
  const audit=await app.runtime.db.selectFrom('audit_event').select('before_after').where('entity_id','=',batch.id).executeTakeFirstOrThrow();
  expect(audit.before_after).toMatchObject({after:{approvalInboxId:approval.id}});
  expect((await write('/card-batches/'+batch.id+'/returns',{count:2,expectedReturnedCount:0})).statusCode).toBe(200);
  expect((await write('/card-batches',{...input,...seenProgress(await detail())})).statusCode).toBe(201);
  const complete=await detail();
  expect(complete.progress).toEqual({registered:2,total:2,remaining:0});
  expect(complete.needsAttention).toBe(false);
  expect(complete.batches).toHaveLength(2);
  expect(complete.allowedActions).toContain('REGISTER');
  expect((await write('/card-batches',{...input,...seenProgress(complete)})).statusCode).toBe(201);
  expect((await detail()).progress).toEqual({registered:3,total:2,remaining:0});
  await acceptApprovalEvent(app.runtime,{...event,eventId:randomUUID(),action:'REVOKE'});
  expect((await detail()).allowedActions).not.toContain('REGISTER');
  expect((await write('/card-batches',initial)).json()).toMatchObject({code:'APPROVAL_REVOKED'});
  const ledger=CardBatchListSchema.parse((await read('/card-batches?status=all&q='+encodeURIComponent(recipientName))).json());
  expect(ledger.items).toHaveLength(3);
  for(const item of ledger.items)expect(item).toMatchObject({approvalInboxId:approval.id,approvalRevoked:item.id!==batch.id,returnedCount:item.id===batch.id?2:0});
 });
 it('APR-08 APR-07 backfill queues a fresh instance check for a historical order and flags its outstanding cards',async()=>{
  const {form,approval}=await fixture(false);
  const reservation=await attachLegacyReservation(approval.id);
  const recipientName='合成补拉'+randomUUID().slice(0,8);
  const registered=await write('/card-batches',{...seenProgress(approval),recipientName,approvalInboxId:approval.id,headcount:1,cardCount:1,purpose:'VISITOR',expiresOn:'2099-11-02'});
  expect(registered.statusCode,registered.body).toBe(201);
  const batch=CardBatchResponseSchema.parse(registered.json()).batch;
  expect(batch.approvalRevoked).toBe(false);
  const before=await app.runtime.db.selectFrom('approval_inbox').selectAll().where('id','=',approval.id).executeTakeFirstOrThrow();

  form.finalAction='REVOKE';
  listInstances=async()=>({instanceIds:[form.instanceId],nextCursor:null});
  const send=vi.spyOn(app.runtime.boss,'send');
  try{
   const response=await write('/approval-backfills',{from:'2026-10-01T00:00:00Z',to:'2026-10-04T00:00:00Z'},admin);
   expect(response.statusCode,response.body).toBe(202);
   await processApprovalBackfill(app.runtime,ApprovalBackfillResponseSchema.parse(response.json()).backfill.id);
   expect(send).toHaveBeenCalledWith(app.runtime.approvalQueue,{inboxId:approval.id,phase:'FETCH'},expect.any(Object));
   await processApprovalInbox(app.runtime,approval.id,'FETCH');
  }finally{
   send.mockRestore();
   listInstances=async()=>({instanceIds:[],nextCursor:null});
  }
  const revoked=ApprovalResponseSchema.parse((await read('/approvals/'+approval.id)).json()).approval;
  expect(revoked).toMatchObject({reservation,processingState:'CREATED',source:{state:'REVOKED',revokedAt:expect.any(String)},needsAttention:false});
  expect(revoked.issues.map(issue=>issue.code)).toContain('SOURCE_REVOKED');
  expect(revoked.allowedActions).not.toContain('REGISTER');
  expect(await app.runtime.db.selectFrom('approval_inbox').selectAll().where('id','=',approval.id).executeTakeFirstOrThrow()).toMatchObject({
   source_revision_id:before.source_revision_id,normalized_revision_id:before.normalized_revision_id,claim_token:null,
  });
  const ledger=CardBatchListSchema.parse((await read('/card-batches?status=all&q='+encodeURIComponent(recipientName))).json());
  expect(ledger.items).toEqual([expect.objectContaining({id:batch.id,approvalRevoked:true})]);
 });
 it('LED-08 detail and list count the current corrected draft or historical normalized roster',async()=>{
  const {approval,event}=await fixture(false);
  const correctable=await draft(approval),payload=fixedPayload(correctable);
  payload.rows.pop();
  const saved=await write('/approval-correction-drafts/'+correctable.draft.id,{
   expectedInboxVersion:correctable.draft.inboxVersion,expectedDraftVersion:correctable.draft.version,payload,
  },front,'PUT');
  expect(saved.statusCode,saved.body).toBe(200);
  expect(await app.runtime.db.selectFrom('approval_inbox').select('effective_total')
   .where('id','=',approval.id).executeTakeFirstOrThrow()).toEqual({effective_total:1});
  const legacy=await fixture(false);
  await app.runtime.db.transaction().execute(async db=>{
   const inbox=await db.selectFrom('approval_inbox').selectAll().where('id','=',legacy.approval.id).forUpdate().executeTakeFirstOrThrow();
   const normalized=await loadApprovalPayload(db,app.runtime,inbox,inbox.normalized_revision_id!);
   const shortened={...normalized,rows:normalized.rows.slice(0,1)};
   const id=await saveApprovalRevision(db,app.runtime,inbox,'NORMALIZED',shortened,{mappingVersion:inbox.mapping_version,normalized:shortened});
   await db.updateTable('approval_inbox').set({normalized_revision_id:id,effective_total:null}).where('id','=',inbox.id).execute();
  });
  await attachLegacyReservation(legacy.approval.id);
  await app.runtime.db.updateTable('approval_inbox').set({effective_total:null}).where('id','=',approval.id).execute();
  await backfillApprovalTotals(app.runtime);

  const page=ApprovalsResponseSchema.parse((await read('/approvals?limit=100')).json());
  for(const id of [approval.id,legacy.approval.id]){
   expect(await app.runtime.db.selectFrom('approval_row_map').select('row_id').where('inbox_id','=',id).execute()).toHaveLength(2);
   const detail=ApprovalResponseSchema.parse((await read('/approvals/'+id)).json()).approval;
   expect(detail.progress).toEqual({total:1,registered:0,remaining:1});
   expect(page.approvals.find(row=>row.id===id)?.progress).toEqual(detail.progress);
  }
  const input={recipientName:'合成修正名单',approvalInboxId:approval.id,headcount:1,cardCount:1,purpose:'VISITOR',expiresOn:'2099-11-02'};
  expect((await write('/card-batches',{...input,...seenProgress(approval)})).json()).toMatchObject({code:'APPROVAL_PROGRESS_STALE'});
  const corrected=ApprovalResponseSchema.parse((await read('/approvals/'+approval.id)).json()).approval;
  const registered=await write('/card-batches',{...input,...seenProgress(corrected)});
  expect(registered.statusCode,registered.body).toBe(201);
  expect(ApprovalResponseSchema.parse((await read('/approvals/'+approval.id)).json()).approval).toMatchObject({
   progress:{total:1,registered:1,remaining:0},needsAttention:false,
  });
  await acceptApprovalEvent(app.runtime,{...event,eventId:randomUUID()});
  await processApprovalInbox(app.runtime,approval.id);
  expect(ApprovalResponseSchema.parse((await read('/approvals/'+approval.id)).json()).approval.progress).toEqual({total:2,registered:1,remaining:1});
 });
 it('LED-08 结单和撤销同步更新待处理、分页总数和审计，保留实际登记进度',async()=>{
  const {approval}=await fixture(),url='/approvals/'+approval.id+'/closure';
  const page=async(query:string)=>ApprovalsResponseSchema.parse((await read('/approvals?'+query)).json());
  const before=await page('needsAttention=true&limit=1');
  const key=randomUUID(),input={expectedVersion:approval.version,closed:true,note:'其余人员不来了'};
  expect((await write(url,input,cleaner)).statusCode).toBe(403);
  const response=await write(url,input,front,'POST',key);
  expect(response.statusCode,response.body).toBe(200);
  const closed=ApprovalResponseSchema.parse(response.json()).approval;
  expect(closed).toMatchObject({needsAttention:false,closedAt:expect.any(String),progress:approval.progress,allowedActions:['REOPEN']});
  expect((await write(url,input,front,'POST',key)).json()).toEqual(response.json());
  expect((await write(url,input)).statusCode).toBe(409);
  const audit=await app.runtime.db.selectFrom('audit_event').select(['before_after','actor_id'])
   .where('action','=','approval.closed').where('entity_id','=',approval.id).execute();
  expect(audit).toEqual([{actor_id:staff.front,before_after:expect.objectContaining({
   note:input.note,before:expect.objectContaining({closedAt:null}),after:expect.objectContaining({closedAt:closed.closedAt}),
  })}]);
  const pending=await page('needsAttention=true&limit=100');
  expect(pending.pendingCount).toBe(before.pendingCount-1);
  expect(pending.approvals.some(row=>row.id===approval.id)).toBe(false);
  expect((await page('needsAttention=false&limit=100')).approvals.find(row=>row.id===approval.id))
   .toMatchObject({closedAt:closed.closedAt,needsAttention:false});
  expect((await write('/card-batches',{...seenProgress(approval),recipientName:'合成结单',approvalInboxId:approval.id,headcount:1,
   cardCount:1,purpose:'VISITOR',expiresOn:'2099-11-02'})).statusCode).toBe(409);
  const reopened=await write(url,{closed:false,expectedVersion:closed.version});
  expect(ApprovalResponseSchema.parse(reopened.json()).approval).toMatchObject({
   closedAt:null,needsAttention:true,allowedActions:expect.arrayContaining(['REGISTER','CLOSE']),
  });
  expect((await page('needsAttention=true&limit=1')).pendingCount).toBe(before.pendingCount);
  expect(await app.runtime.db.selectFrom('audit_event').select('id').where('entity_id','=',approval.id)
   .where('action','=','approval.reopened').execute()).toHaveLength(1);
 });
 it('LED-08 已建单审批可以无备注结单，保留订单关联',async()=>{
  const {approval}=await fixture(false),reservation=await attachLegacyReservation(approval.id);
  const result=await write('/approvals/'+approval.id+'/closure',{expectedVersion:approval.version,closed:true});
  expect(result.statusCode,result.body).toBe(200);
  expect(ApprovalResponseSchema.parse(result.json()).approval).toMatchObject({
   reservation,processingState:'CREATED',needsAttention:false,closedAt:expect.any(String),
   allowedActions:expect.arrayContaining(['OPEN_RESERVATION','REOPEN']),
  });
 });
 it('LED-08 分批登记人数留空时仍待处理，结单、撤销和补齐同步更新列表和首页计数',async()=>{
  const {approval}=await fixture(false);
  expect(approval.issues).toEqual([]);
  const input={recipientName:'合成分批登记',approvalInboxId:approval.id,cardCount:1,purpose:'VISITOR',expiresOn:'2099-11-02'};
  const known=await write('/card-batches',{...input,...seenProgress(approval),headcount:2});
  expect(known.statusCode,known.body).toBe(201);
  const pendingPage=async(limit:number)=>{
   const response=await read('/approvals?needsAttention=true&limit='+limit);
   expect(response.statusCode,response.body).toBe(200);
   return ApprovalsResponseSchema.parse(response.json());
  };
  const baseline=(await pendingPage(1)).pendingCount;
  const expectPending=async(pending:boolean)=>{
   const {approvals}=await pendingPage(100);
   const row=approvals.find(item=>item.id===approval.id);
   if(pending) expect(row).toMatchObject({needsAttention:true,progress:{total:2,registered:null,remaining:null}});
   else expect(row).toBeUndefined();
   expect((await pendingPage(1)).pendingCount).toBe(baseline+Number(pending));
  };
  await expectPending(false);

  const detail=async()=>ApprovalResponseSchema.parse((await read('/approvals/'+approval.id)).json()).approval;
  const unknown=await write('/card-batches',{...input,...seenProgress(await detail())});
  expect(unknown.statusCode,unknown.body).toBe(201);
  const {batch}=CardBatchResponseSchema.parse(unknown.json());
  expect(batch.headcount).toBeNull();
  const unclosed=await detail(),progress={total:2,registered:null,remaining:null};
  expect(unclosed).toMatchObject({closedAt:null,needsAttention:true,progress});
  const continued={...input,...seenProgress(unclosed),headcount:1};
  expect((await write('/card-batches',continued)).statusCode).toBe(201);
  expect((await write('/card-batches',continued,admin)).json()).toMatchObject({code:'APPROVAL_PROGRESS_STALE'});
  await expectPending(true);

  const url='/approvals/'+approval.id+'/closure';
  const closedResponse=await write(url,{closed:true,expectedVersion:unclosed.version});
  expect(closedResponse.statusCode,closedResponse.body).toBe(200);
  const closed=ApprovalResponseSchema.parse(closedResponse.json()).approval;
  expect(closed).toMatchObject({closedAt:expect.any(String),needsAttention:false,progress});
  await expectPending(false);

  const reopened=await write(url,{closed:false,expectedVersion:closed.version});
  expect(reopened.statusCode,reopened.body).toBe(200);
  expect(ApprovalResponseSchema.parse(reopened.json()).approval).toMatchObject({closedAt:null,needsAttention:true,progress});
  await expectPending(true);

  await app.runtime.db.updateTable('card_batch').set({headcount:1}).where('id','=',batch.id).execute();
  expect(await detail()).toMatchObject({closedAt:null,needsAttention:false,progress:{total:2,registered:4,remaining:0}});
  await expectPending(false);
 });
 it('LED-08 一条坏修订不阻断其他回填，列表、计数和首页提醒均不解密',async()=>{
  const bad=(await fixture(false)).approval,good=(await fixture(false)).approval,db=app.runtime.db;
  const inbox=await db.selectFrom('approval_inbox').selectAll().where('id','=',bad.id).executeTakeFirstOrThrow();
  const original=await db.selectFrom('approval_payload_revision').selectAll()
   .where('id','=',inbox.normalized_revision_id!).executeTakeFirstOrThrow();
  const id=randomUUID();
  // 密文绑定修订编号，复制到新编号模拟无法解密的历史数据。
  await db.insertInto('approval_payload_revision').values({id,inbox_id:bad.id,kind:'NORMALIZED',
   version:original.version+1,payload_encrypted:original.payload_encrypted}).execute();
  await db.updateTable('approval_inbox').set({normalized_revision_id:id,effective_total:null}).where('id','=',bad.id).execute();
  await db.updateTable('approval_inbox').set({effective_total:null}).where('id','=',good.id).execute();
  await backfillApprovalTotals(app.runtime);
  expect((await read('/approvals/'+bad.id)).json()).toMatchObject({code:'APPROVAL_DETAILS_UNAVAILABLE'});
  expect((await read('/approvals/'+good.id)).statusCode).toBe(200);
  const decrypt=vi.spyOn(app.runtime.approvals!.vault,'decrypt');
  try {
   const page=ApprovalsResponseSchema.parse((await read('/approvals?limit=100')).json());
   expect(page.approvals.find(row=>row.id===bad.id)?.progress?.total).toBeNull();
   expect(page.approvals.find(row=>row.id===good.id)?.progress?.total).toBe(2);
   const home=ApprovalsResponseSchema.parse((await read('/approvals?needsAttention=true&limit=1')).json());
   expect(home.pendingCount).toBe(page.approvals.filter(row=>row.needsAttention).length);
   expect(home.approvals).toHaveLength(1);
   expect(home.nextCursor).not.toBeNull();
   const next=ApprovalsResponseSchema.parse((await read('/approvals?needsAttention=true&limit=1&cursor='+home.nextCursor)).json());
   expect(next.pendingCount).toBe(home.pendingCount);
   expect(next.approvals[0]?.id).not.toBe(home.approvals[0]?.id);
   expect(decrypt).not.toHaveBeenCalled();
  } finally {decrypt.mockRestore();}
 });
 it('LED-08 pending and non-pending pages agree with registration progress and parsing issues',async()=>{
  const pending=await fixture(false),complete=await fixture(false),problem=await fixture(),revoked=await fixture(false),waiting=await fixture(false);
  for(const {approval} of [complete,problem]){
   const registered=await write('/card-batches',{...seenProgress(approval),recipientName:'合成筛选',approvalInboxId:approval.id,headcount:2,cardCount:1,purpose:'VISITOR',expiresOn:'2099-11-02'});
   expect(registered.statusCode,registered.body).toBe(201);
  }
  await acceptApprovalEvent(app.runtime,{...revoked.event,eventId:randomUUID(),action:'REVOKE'});
  waiting.form.finalAction='START';
  await processApprovalInbox(app.runtime,waiting.approval.id);
  const expected=new Map([
   [pending.approval.id,true],[problem.approval.id,true],[complete.approval.id,false],
   [revoked.approval.id,false],[waiting.approval.id,false],
  ]);
  for(const attention of [true,false]){
   const seen=new Set<string>();
   let cursor:string|null=null;
   do{
    const response=await read(`/approvals?limit=1&needsAttention=${attention}${cursor?'&cursor='+cursor:''}`);
    expect(response.statusCode,response.body).toBe(200);
    const page=ApprovalsResponseSchema.parse(response.json());
    for(const row of page.approvals){
     expect(row.needsAttention).toBe(attention);
     expect(seen.has(row.id)).toBe(false);
     seen.add(row.id);
    }
    cursor=page.nextCursor;
   }while(cursor);
   for(const [id,needed] of expected)expect(seen.has(id)).toBe(needed===attention);
  }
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
