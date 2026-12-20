import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import type { ProviderApprovalEvent, ProviderApprovalForm } from '@hms/contracts/server';
import { syntheticApprovalForm, syntheticApprovalMapping, syntheticApprovalRows } from '../../../../packages/domain/test/helpers/approval-form.js';
import { createDevelopmentApplication } from '../dev-application.js';
import * as reservationOrders from '../reservation-orders.js';
import { ApiFailure } from '../errors.js';
import { asJson } from '../inventory-common.js';
import { acceptApprovalEvent, processApprovalInbox } from '../approval-processing.js';
const origin='http://127.0.0.1:5173',scopeId=randomUUID(),forms=new Map<string,ProviderApprovalForm>();
let app:Awaited<ReturnType<typeof createDevelopmentApplication>>;
beforeAll(async()=>{
 app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin,secureCookies:false,developmentKey:'synthetic-approval-session-key-32-bytes',outboxQueue:'test.outbox.'+randomUUID(),approvalQueue:'test.approval.'+randomUUID(),
  personalData:integrationPersonalDataConfig(),
  approvals:{scopeId,activeKeyVersion:'test',encryptionKeys:{test:Buffer.alloc(32,84)},fingerprintKey:Buffer.alloc(32,85),provider:{getInstance:async({instanceId})=>{const form=forms.get(instanceId);if(!form)throw new Error('SYNTHETIC_PROVIDER_UNAVAILABLE');return form;},listInstances:async()=>({instanceIds:[],nextCursor:null})}}});
 await app.runtime.db.insertInto('approval_mapping').values({id:randomUUID(),scope_id:scopeId,template_id:syntheticApprovalMapping.templateId,mapping:asJson(syntheticApprovalMapping),created_by:'00000000-0000-4000-8000-000000000001',updated_by:'00000000-0000-4000-8000-000000000001'}).execute();
});
afterAll(async()=>{await app?.close();});
function fixture(count=6){const instanceId=randomUUID(),{form}=syntheticApprovalForm(Array.from({length:count},(_,i)=>({name:`合成审批访客${i+1}`,document:'',gender:i%2?'女':'男',phone:''})));form.instanceId=instanceId;forms.set(instanceId,form);const event:ProviderApprovalEvent={scopeId,eventId:randomUUID(),messageId:randomUUID(),instanceId,templateId:form.templateId,action:'AGREE',occurredAt:new Date().toISOString(),raw:{synthetic:true}};return{form,event};}
async function box(id:string){return app.runtime.db.selectFrom('approval_inbox').selectAll().where('id','=',id).executeTakeFirstOrThrow();}
describe('APR-01 APR-03 durable synthetic approval processing',()=>{
 it('APR-01 APR-08 ten duplicate deliveries and concurrent workers create one complete six-person unassigned reservation',async()=>{
  const {event}=fixture();const accepted=await Promise.all(Array.from({length:10},()=>acceptApprovalEvent(app.runtime,event)));expect(new Set(accepted.map(a=>a.inboxId)).size).toBe(1);const id=accepted[0]!.inboxId;
  expect(await app.runtime.db.selectFrom('approval_event').select('id').where('inbox_id','=',id).execute()).toHaveLength(1);
  await Promise.all([processApprovalInbox(app.runtime,id),processApprovalInbox(app.runtime,id)]);const inbox=await box(id);expect(inbox.processing_state).toBe('CREATED');expect(inbox.reservation_id).not.toBeNull();
  const reservation=await app.runtime.db.selectFrom('reservation').selectAll().where('id','=',inbox.reservation_id!).executeTakeFirstOrThrow();expect(reservation.during).toBe('[2026-10-03,2026-10-05)');expect(reservation.created_by).toBeNull();
  expect(await app.runtime.db.selectFrom('reservation_member').select('id').where('reservation_id','=',reservation.id).execute()).toHaveLength(6);expect(await app.runtime.db.selectFrom('room_stay').select('id').where('reservation_id','=',reservation.id).execute()).toHaveLength(0);
 });
 it('APR-04 missing second gender retains all rows in a correction-ready inbox without creating an order',async()=>{
  const {event,form}=fixture(3);const table=syntheticApprovalRows(form);table[1]!.cells.find(c=>c.key==='gender')!.value='';
  const {inboxId}=await acceptApprovalEvent(app.runtime,event);await processApprovalInbox(app.runtime,inboxId);const inbox=await box(inboxId);expect(inbox.processing_state).toBe('NEEDS_ACTION');expect(inbox.reservation_id).toBeNull();expect(inbox.issues).toEqual(expect.arrayContaining([expect.objectContaining({code:'APPROVAL_GENDER_MISSING',originalRowNumber:2})]));
  expect(await app.runtime.db.selectFrom('approval_row_map').select('row_id').where('source_revision_id','=',inbox.source_revision_id!).execute()).toHaveLength(3);
 });
 it('APR-07 earlier revocation tombstone survives later agreement and detail replay',async()=>{
  const {event}=fixture(1);const {inboxId}=await acceptApprovalEvent(app.runtime,{...event,action:'REVOKE'});await acceptApprovalEvent(app.runtime,{...event,eventId:randomUUID()});await processApprovalInbox(app.runtime,inboxId);
  expect(await box(inboxId)).toMatchObject({source_state:'REVOKED',processing_state:'REVOKED',reservation_id:null});
 });
 it('APR-01 a first receipt without encryption configuration keeps only safe metadata and retry protects the original event after recovery',async()=>{
  const {event}=fixture(1);event.raw={syntheticSecret:'110101199001010011'};await expect(acceptApprovalEvent({...app.runtime,approvals:undefined},event)).rejects.toMatchObject({code:'PERSONAL_DATA_UNAVAILABLE'});
  const inbox=await app.runtime.db.selectFrom('approval_inbox').selectAll().where('scope_id','=',scopeId).where('instance_id','=',event.instanceId).executeTakeFirstOrThrow();expect(await app.runtime.db.selectFrom('approval_payload_revision').selectAll().where('inbox_id','=',inbox.id).execute()).toHaveLength(0);
  const second={...event,eventId:randomUUID()};await expect(acceptApprovalEvent({...app.runtime,approvals:undefined},second)).rejects.toMatchObject({code:'PERSONAL_DATA_UNAVAILABLE'});
  await expect(acceptApprovalEvent(app.runtime,event)).resolves.toEqual({durable:true,inboxId:inbox.id});await acceptApprovalEvent(app.runtime,event);expect(await app.runtime.db.selectFrom('approval_payload_revision').select('id').where('inbox_id','=',inbox.id).execute()).toHaveLength(1);
  await acceptApprovalEvent(app.runtime,second);expect(await app.runtime.db.selectFrom('approval_payload_revision').select('id').where('inbox_id','=',inbox.id).execute()).toHaveLength(2);
 });
 it('APR-08 a worker encountering an unexpired crash lease schedules recovery rather than acknowledging the last wakeup forever',async()=>{
  const {event}=fixture(1),{inboxId}=await acceptApprovalEvent(app.runtime,event);await app.runtime.db.updateTable('approval_inbox').set({claim_token:randomUUID(),lease_until:new Date(Date.now()+60000),processing_state:'PROCESSING'}).where('id','=',inboxId).execute();
  const send=vi.spyOn(app.runtime.boss,'send');try{await processApprovalInbox(app.runtime,inboxId);expect(send).toHaveBeenCalledWith(app.runtime.approvalQueue,{inboxId,phase:'FETCH'},expect.objectContaining({startAfter:expect.any(Number)}));}finally{send.mockRestore();}
 });
 it('APR-07 a revocation arriving during external fetch invalidates its stale create claim',async()=>{
  const {event}=fixture(1),{inboxId}=await acceptApprovalEvent(app.runtime,event);let entered!:()=>void,release!:()=>void;const entry=new Promise<void>(resolve=>{entered=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});const provider=app.runtime.approvals!.provider,original=provider.getInstance;
  const fetch=vi.spyOn(provider,'getInstance').mockImplementation(async input=>{entered();await gate;return original(input);});try{const processing=processApprovalInbox(app.runtime,inboxId);await entry;await acceptApprovalEvent(app.runtime,{...event,eventId:randomUUID(),action:'REVOKE'});release();await processing;}finally{release();fetch.mockRestore();}
  expect(await box(inboxId)).toMatchObject({source_state:'REVOKED',processing_state:'REVOKED',reservation_id:null});
 });
 it('APR-01 an existing transport identity cannot acknowledge a different business instance or action',async()=>{
  const {event}=fixture(1);await acceptApprovalEvent(app.runtime,event);await expect(acceptApprovalEvent(app.runtime,{...event,instanceId:randomUUID()})).rejects.toMatchObject({code:'APPROVAL_DRAFT_STALE'});await expect(acceptApprovalEvent(app.runtime,{...event,action:'REVOKE'})).rejects.toMatchObject({code:'APPROVAL_DRAFT_STALE'});
 });
 it('APR-03 APR-04 IDC-04 validates document gender before the first protected form write and persists only mask/HMAC metadata',async()=>{
  const {event,form}=fixture(1),raw=['999999','20000101','001','1'].join(''),table=syntheticApprovalRows(form);table[0]!.cells.find(cell=>cell.key==='document')!.value=raw;table[0]!.cells.find(cell=>cell.key==='gender')!.value='女';
  const {inboxId}=await acceptApprovalEvent(app.runtime,event);await processApprovalInbox(app.runtime,inboxId);const inbox=await box(inboxId);expect(inbox.reservation_id).toBeNull();expect(inbox.issues).toEqual(expect.arrayContaining([expect.objectContaining({code:'APPROVAL_DOCUMENT_GENDER_MISMATCH'})]));
  const revisions=await app.runtime.db.selectFrom('approval_payload_revision').selectAll().where('inbox_id','=',inboxId).execute();expect(JSON.stringify(revisions)).not.toContain(raw);const firstForm=revisions.find(row=>row.id===inbox.source_revision_id)!;expect(firstForm.identity_fingerprints).toEqual([expect.objectContaining({type:'CN_ID',hmac:app.runtime.personalData!.identity.fingerprint('CN_ID',raw),masked:expect.stringContaining('*')})]);
 });
 it('APR-03 BLK-02 blacklist matching creates the complete order with an assignment warning without silently approving any member',async()=>{
  const {event,form}=fixture(1),raw=['999999','20000101','001','1'].join(''),table=syntheticApprovalRows(form);table[0]!.cells.find(cell=>cell.key==='document')!.value=raw;table[0]!.cells.find(cell=>cell.key==='gender')!.value='男';const entry=randomUUID();await app.runtime.db.insertInto('blacklist_entry').values({id:entry,name:'合成名单核对',number_hmac:app.runtime.personalData!.identity.fingerprint('CN_ID',raw),reason:'合成核对原因'}).execute();
  try{const {inboxId}=await acceptApprovalEvent(app.runtime,event);await processApprovalInbox(app.runtime,inboxId);const inbox=await box(inboxId);expect(inbox.processing_state).toBe('CREATED');expect(inbox.issues).toEqual(expect.arrayContaining([expect.objectContaining({code:'BLACKLIST_MATCH',blocks:'ASSIGN_MEMBER'})]));const members=await app.runtime.db.selectFrom('reservation_member').selectAll().where('reservation_id','=',inbox.reservation_id!).execute();expect(members).toHaveLength(1);expect(members[0]?.blacklist_override_by).toBeNull();expect(await app.runtime.db.selectFrom('room_stay').select('id').where('reservation_id','=',inbox.reservation_id!).execute()).toHaveLength(0);}finally{await app.runtime.db.updateTable('blacklist_entry').set({active:false}).where('id','=',entry).execute();}
 });
 it('APR-03 APR-04 duplicate identities retain every protected row for explicit correction without a partial reservation',async()=>{
  const {event,form}=fixture(2),raw=['999999','20000101','001','1'].join(''),table=syntheticApprovalRows(form);for(const row of table){row.cells.find(cell=>cell.key==='document')!.value=raw;row.cells.find(cell=>cell.key==='gender')!.value='男';}
  const {inboxId}=await acceptApprovalEvent(app.runtime,event);await processApprovalInbox(app.runtime,inboxId);const inbox=await box(inboxId);expect(inbox.processing_state).toBe('NEEDS_ACTION');expect(inbox.reservation_id).toBeNull();expect(inbox.normalized_revision_id).not.toBeNull();expect(await app.runtime.db.selectFrom('approval_row_map').select('row_id').where('source_revision_id','=',inbox.source_revision_id!).execute()).toHaveLength(2);expect(inbox.issues).toEqual(expect.arrayContaining([expect.objectContaining({code:'APPROVAL_IDENTITY_DUPLICATE',originalRowNumber:1}),expect.objectContaining({code:'APPROVAL_IDENTITY_DUPLICATE',originalRowNumber:2})]));
 });
 it('APR-04 INV-H a late creation rejection rolls back the complete order but keeps the protected source and correction rows',async()=>{
  const {event}=fixture(2),{inboxId}=await acceptApprovalEvent(app.runtime,event);const original=reservationOrders.createApprovalReservation;let attempted:string|null=null;
  const create=vi.spyOn(reservationOrders,'createApprovalReservation').mockImplementation(async(...args)=>{const result=await original(...args);attempted=result.reservation.id;throw new ApiFailure(409,'IDENTITY_CONFLICT');});try{await processApprovalInbox(app.runtime,inboxId);}finally{create.mockRestore();}
  const inbox=await box(inboxId);expect(inbox.normalized_revision_id).not.toBeNull();expect(inbox.processing_state).toBe('NEEDS_ACTION');expect(inbox.reservation_id).toBeNull();expect(attempted).not.toBeNull();expect(await app.runtime.db.selectFrom('reservation').select('id').where('id','=',attempted!).execute()).toHaveLength(0);expect(await app.runtime.db.selectFrom('audit_event').select('id').where('entity_id','=',attempted!).execute()).toHaveLength(0);expect(await app.runtime.db.selectFrom('approval_row_map').select('row_id').where('source_revision_id','=',inbox.source_revision_id!).execute()).toHaveLength(2);expect(await app.runtime.db.selectFrom('approval_attempt').select('safe_code').where('inbox_id','=',inboxId).where('phase','=','CREATE').where('outcome','=','FAILED').execute()).toEqual([{safe_code:'IDENTITY_CONFLICT'}]);
 });
 it('APR-01 INV-H a queue insert failure rolls back durable receipt instead of giving false acknowledgement',async()=>{
  const {event}=fixture(1),send=vi.spyOn(app.runtime.boss,'send').mockRejectedValueOnce(new Error('SYNTHETIC_QUEUE_FAILURE'));
  try{await expect(acceptApprovalEvent(app.runtime,event)).rejects.toThrow();}finally{send.mockRestore();}
  expect(await app.runtime.db.selectFrom('approval_inbox').select('id').where('scope_id','=',scopeId).where('instance_id','=',event.instanceId).execute()).toHaveLength(0);
 });
});
