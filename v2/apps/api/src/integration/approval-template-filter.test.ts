import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';
import { ApprovalBackfillResponseSchema, ApprovalCorrectionResponseSchema, ApprovalResponseSchema, ApprovalsResponseSchema } from '@hms/contracts';
import type { ApprovalProvider, ProviderApprovalEvent, ProviderApprovalForm } from '@hms/contracts/server';
import { syntheticApprovalForm, syntheticApprovalMapping, syntheticApprovalRows } from '../../../../packages/domain/test/helpers/approval-form.js';
import { createDevelopmentApplication } from '../dev-application.js';
import { acceptApprovalEvent, processApprovalInbox } from '../approval-processing.js';
import { processApprovalBackfill } from '../approval-backfills.js';
import { createApprovalStreamSimulator } from '@hms/simulators';
import { startApprovalStream } from '../approval-stream.js';
import { asJson } from '../inventory-common.js';
import { staff, type Identity } from './team-test-fixtures.js';
const origin='http://127.0.0.1:5173',scopeId=randomUUID(),forms=new Map<string,ProviderApprovalForm>();
let app:Awaited<ReturnType<typeof createDevelopmentApplication>>,admin:Identity,front:Identity;
let listInstances:ApprovalProvider['listInstances']=async()=>({instanceIds:[],nextCursor:null});
beforeAll(async()=>{
 app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin,secureCookies:false,developmentKey:'synthetic-template-filter-session-key',outboxQueue:'test.outbox.'+randomUUID(),approvalQueue:'test.approval.'+randomUUID(),personalData:integrationPersonalDataConfig(),approvals:{scopeId,activeKeyVersion:'test',encryptionKeys:{test:Buffer.alloc(32,84)},fingerprintKey:Buffer.alloc(32,85),provider:{getInstance:async({instanceId})=>{const form=forms.get(instanceId);if(!form)throw new Error('SYNTHETIC_PROVIDER_UNAVAILABLE');return structuredClone(form);},listInstances:input=>listInstances(input)}}});
 admin=await login(staff.admin);front=await login(staff.front);
});
afterAll(async()=>{await app?.close();});
async function login(id:string){const r=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId:id}});expect(r.statusCode,r.body).toBe(201);return{cookie:r.cookies.map(c=>`${c.name}=${c.value}`).join('; '),csrf:r.json<{csrfToken:string}>().csrfToken};}
function read(url:string,who=front){return app.app.inject({url:'/api'+url,headers:{cookie:who.cookie}});}
function write(url:string,payload:object,who=front,method:'POST'|'PUT'='POST'){return app.app.inject({method,url:'/api'+url,payload,headers:{cookie:who.cookie,origin,'x-csrf-token':who.csrf,'idempotency-key':randomUUID()}});}
function fixture(){const {form}=syntheticApprovalForm([{name:'合成非住宿申请人',document:'',gender:'女',phone:''}]);form.instanceId=randomUUID();form.templateId='synthetic-template-'+randomUUID();forms.set(form.instanceId,form);const event:ProviderApprovalEvent={scopeId,eventId:randomUUID(),messageId:randomUUID(),instanceId:form.instanceId,templateId:form.templateId,action:'AGREE',occurredAt:new Date().toISOString(),raw:{title:'合成非住宿申请人请假全文',syntheticSecret:'SYNTHETIC-PRIVATE-LEAVE'}};return{form,event,mappingId:randomUUID()};}
async function mapping(f:ReturnType<typeof fixture>,enabled=true,version=0){const r=await write('/approval-mappings/'+f.mappingId,{expectedVersion:version,mapping:{...syntheticApprovalMapping,templateId:f.form.templateId,enabled}},admin,'PUT');expect(r.statusCode,r.body).toBe(200);return r.json<{mapping:{version:number}}>().mapping.version;}
async function box(id:string){return app.runtime.db.selectFrom('approval_inbox').selectAll().where('id','=',id).executeTakeFirstOrThrow();}
async function revisions(id:string){return app.runtime.db.selectFrom('approval_payload_revision').selectAll().where('inbox_id','=',id).execute();}
async function attention(id:string){return app.runtime.db.selectFrom('outbox').selectAll().where('topic','=','approval.attention').where('payload','@>',asJson({approvalId:id})).execute();}
async function backfill(f:ReturnType<typeof fixture>){listInstances=async({templateId})=>({instanceIds:templateId===f.form.templateId?[f.form.instanceId]:[],nextCursor:null});try{const r=await write('/approval-backfills',{from:'2026-10-01T00:00:00Z',to:'2026-10-04T00:00:00Z'},admin);expect(r.statusCode,r.body).toBe(202);const id=ApprovalBackfillResponseSchema.parse(r.json()).backfill.id;await processApprovalBackfill(app.runtime,id);return id;}finally{listInstances=async()=>({instanceIds:[],nextCursor:null});}}

it.each([false,true])('[APR-01][APR-04][NTF-01][IDC-04] unmapped or disabled template (%s) stores metadata only and needs no payload vault',async disabled=>{
 const f=fixture();if(disabled)await mapping(f,false);const get=vi.spyOn(app.runtime.approvals!.provider,'getInstance'),encrypt=vi.spyOn(app.runtime.approvals!.vault,'encrypt'),send=vi.spyOn(app.runtime.boss,'send');
 try{const result=await acceptApprovalEvent({...app.runtime,approvals:undefined},f.event);expect(result.durable).toBe(true);await processApprovalInbox(app.runtime,result.inboxId);await acceptApprovalEvent(app.runtime,f.event);
  expect(await box(result.inboxId)).toMatchObject({processing_state:'IGNORED',source_state:'UNKNOWN',reservation_id:null,source_revision_id:null,normalized_revision_id:null,approval_link:null,issues:[]});expect(await revisions(result.inboxId)).toHaveLength(0);expect(await attention(result.inboxId)).toHaveLength(0);expect(get).not.toHaveBeenCalled();expect(encrypt).not.toHaveBeenCalled();expect(send).not.toHaveBeenCalled();
  const event=await app.runtime.db.selectFrom('approval_event').selectAll().where('inbox_id','=',result.inboxId).execute();expect(event).toHaveLength(1);expect(event[0]).toMatchObject({payload_revision_id:null,safe_error_code:'APPROVAL_TEMPLATE_IGNORED'});expect(JSON.stringify({event,inbox:await box(result.inboxId)})).not.toContain('SYNTHETIC-PRIVATE-LEAVE');
 }finally{get.mockRestore();encrypt.mockRestore();send.mockRestore();}
});
it('[APR-01][APR-04] ignored inbox is absent from default list but available explicitly without actions or attention',async()=>{
 const f=fixture(),{inboxId}=await acceptApprovalEvent(app.runtime,f.event);await processApprovalInbox(app.runtime,inboxId);
 const defaultPage=ApprovalsResponseSchema.parse((await read('/approvals?limit=100')).json());expect(defaultPage.approvals.some(row=>row.id===inboxId)).toBe(false);
 const ignored=ApprovalsResponseSchema.parse((await read('/approvals?state=IGNORED&limit=100')).json());expect(ignored.approvals.find(row=>row.id===inboxId)).toMatchObject({needsAttention:false,allowedActions:[],processingState:'IGNORED'});
 const detail=ApprovalResponseSchema.parse((await read('/approvals/'+inboxId)).json()).approval;expect(detail).toMatchObject({needsAttention:false,allowedActions:[],parsed:null,rows:[],issues:[]});
 const retry=await write(`/approvals/${inboxId}/retry`,{expectedVersion:detail.version,phase:'FETCH'});expect(retry.statusCode,retry.body).toBe(409);
});
it('[APR-01][APR-03][APR-08] ignored transport replay never captures RAW after mapping enables; explicit new backfill recovers exactly once',async()=>{
 const f=fixture(),{inboxId}=await acceptApprovalEvent(app.runtime,f.event);await processApprovalInbox(app.runtime,inboxId);await mapping(f);
 const get=vi.spyOn(app.runtime.approvals!.provider,'getInstance');try{await acceptApprovalEvent(app.runtime,f.event);await processApprovalInbox(app.runtime,inboxId);expect(await revisions(inboxId)).toHaveLength(0);expect(get).not.toHaveBeenCalled();const ignored=await box(inboxId);expect((await write(`/approvals/${inboxId}/retry`,{expectedVersion:ignored.version,phase:'FETCH'})).statusCode).toBe(409);expect(ApprovalResponseSchema.parse((await read('/approvals/'+inboxId)).json()).approval.allowedActions).toEqual([]);
  await backfill(f);await processApprovalInbox(app.runtime,inboxId);const created=await box(inboxId);expect(created.processing_state).toBe('CREATED');expect(created.reservation_id).not.toBeNull();expect(get).toHaveBeenCalledOnce();
  await backfill(f);await processApprovalInbox(app.runtime,inboxId);expect((await box(inboxId)).reservation_id).toBe(created.reservation_id);expect(get).toHaveBeenCalledOnce();
  const first=await app.runtime.db.selectFrom('approval_event').selectAll().where('scope_id','=',scopeId).where('event_id','=',f.event.eventId).executeTakeFirstOrThrow();expect(first).toMatchObject({payload_revision_id:null,safe_error_code:'APPROVAL_TEMPLATE_IGNORED'});
 }finally{get.mockRestore();}
});
it('[APR-01][APR-07][APR-08] unknown REVOKE metadata becomes permanent tombstone on backfill even if fetched source would incorrectly say AGREE',async()=>{
 const f=fixture(),event={...f.event,action:'REVOKE' as const},{inboxId}=await acceptApprovalEvent(app.runtime,event);expect(await box(inboxId)).toMatchObject({processing_state:'IGNORED',source_state:'UNKNOWN'});await mapping(f);
 const get=vi.spyOn(app.runtime.approvals!.provider,'getInstance');try{await backfill(f);await processApprovalInbox(app.runtime,inboxId);expect(await box(inboxId)).toMatchObject({processing_state:'REVOKED',source_state:'REVOKED',reservation_id:null,revoked_at:new Date(event.occurredAt)});expect(get).not.toHaveBeenCalled();expect(await revisions(inboxId)).toHaveLength(0);expect(await attention(inboxId)).toHaveLength(0);await acceptApprovalEvent(app.runtime,{...f.event,eventId:randomUUID()});expect((await box(inboxId)).reservation_id).toBeNull();}finally{get.mockRestore();}
});
it('[APR-01][APR-04] a legacy queued RECEIVED item for an unmapped template is ignored before provider fetch',async()=>{
 const f=fixture(),id=randomUUID();await app.runtime.db.insertInto('approval_inbox').values({id,scope_id:scopeId,template_id:f.form.templateId,instance_id:f.form.instanceId}).execute();
 const get=vi.spyOn(app.runtime.approvals!.provider,'getInstance');try{await processApprovalInbox(app.runtime,id);expect(get).not.toHaveBeenCalled();expect(await box(id)).toMatchObject({processing_state:'IGNORED',claim_token:null,lease_until:null,issues:[]});expect(await revisions(id)).toHaveLength(0);expect(await attention(id)).toHaveLength(0);}finally{get.mockRestore();}
});
it('[APR-01][APR-04] disabling before a queued worker starts prevents the provider request and any new payload',async()=>{
 const f=fixture();await mapping(f);const {inboxId}=await acceptApprovalEvent(app.runtime,f.event),before=await revisions(inboxId);await mapping(f,false,1);
 const get=vi.spyOn(app.runtime.approvals!.provider,'getInstance');try{await processApprovalInbox(app.runtime,inboxId);expect(get).not.toHaveBeenCalled();expect(await revisions(inboxId)).toEqual(before);expect(await box(inboxId)).toMatchObject({processing_state:'IGNORED',issues:[]});expect(await attention(inboxId)).toHaveLength(0);}finally{get.mockRestore();}
});
it.each([false,true])('[APR-01][APR-04][NTF-01] disabling during external fetch discards the successful/failed result (%s) without storing or notifying',async fails=>{
 const f=fixture();await mapping(f);const {inboxId}=await acceptApprovalEvent(app.runtime,f.event),before=await revisions(inboxId);let entered!:()=>void,release!:()=>void;const entry=new Promise<void>(resolve=>{entered=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});
 const get=vi.spyOn(app.runtime.approvals!.provider,'getInstance').mockImplementation(async()=>{entered();await gate;if(fails)throw new Error('SYNTHETIC_FETCH_FAILURE');return structuredClone(f.form);});let processing:Promise<void>|undefined;
 try{processing=processApprovalInbox(app.runtime,inboxId);await entry;await mapping(f,false,1);release();await processing;expect(await box(inboxId)).toMatchObject({processing_state:'IGNORED',claim_token:null,lease_until:null,issues:[],reservation_id:null});expect(await revisions(inboxId)).toEqual(before);expect(await attention(inboxId)).toHaveLength(0);}finally{release();await processing;get.mockRestore();}
});
it('[APR-01][APR-04] disable then re-enable during external fetch invalidates that mapping version and requires fresh retrieval',async()=>{
 const f=fixture();await mapping(f);const {inboxId}=await acceptApprovalEvent(app.runtime,f.event),before=await revisions(inboxId);let entered!:()=>void,release!:()=>void;const entry=new Promise<void>(resolve=>{entered=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});
 const provider=app.runtime.approvals!.provider,original=provider.getInstance,get=vi.spyOn(provider,'getInstance').mockImplementationOnce(async()=>{entered();await gate;return structuredClone(f.form);});let processing:Promise<void>|undefined;
 try{processing=processApprovalInbox(app.runtime,inboxId);await entry;await mapping(f,false,1);await mapping(f,true,2);release();await processing;expect(await revisions(inboxId)).toEqual(before);expect(await box(inboxId)).toMatchObject({processing_state:'RECEIVED',reservation_id:null,claim_token:null});expect(await attention(inboxId)).toHaveLength(0);get.mockImplementation(original);await processApprovalInbox(app.runtime,inboxId);expect((await box(inboxId)).processing_state).toBe('CREATED');expect(get).toHaveBeenCalledTimes(2);}finally{release();await processing;get.mockRestore();}
});
it('[APR-01][APR-07] CREATED and permanent REVOKED histories survive disabled-template events without capturing additional content',async()=>{
 const f=fixture();await mapping(f);const {inboxId}=await acceptApprovalEvent(app.runtime,f.event);await processApprovalInbox(app.runtime,inboxId);const created=await box(inboxId),before=await revisions(inboxId),notices=await attention(inboxId);await mapping(f,false,1);
 const event={...f.event,eventId:randomUUID(),action:'REVOKE' as const};await acceptApprovalEvent(app.runtime,event);await acceptApprovalEvent(app.runtime,{...f.event,eventId:randomUUID()});await processApprovalInbox(app.runtime,inboxId);expect(await box(inboxId)).toMatchObject({processing_state:'CREATED',reservation_id:created.reservation_id,source_state:'REVOKED',revoked_at:new Date(event.occurredAt)});expect(await revisions(inboxId)).toEqual(before);expect(await attention(inboxId)).toEqual(notices);
 const other=fixture();await mapping(other);const revoked=await acceptApprovalEvent(app.runtime,{...other.event,action:'REVOKE'});await mapping(other,false,1);await acceptApprovalEvent(app.runtime,{...other.event,eventId:randomUUID()});expect(await box(revoked.inboxId)).toMatchObject({processing_state:'REVOKED',source_state:'REVOKED',reservation_id:null});
});
it('[APR-04] disabling invalidates old correction draft presentation and all mutation paths without changing protected history',async()=>{
 const f=fixture();syntheticApprovalRows(f.form)[0]!.cells.find(cell=>cell.key==='gender')!.value='';await mapping(f);const {inboxId}=await acceptApprovalEvent(app.runtime,f.event);await processApprovalInbox(app.runtime,inboxId);const inbox=await box(inboxId),created=await write(`/approvals/${inboxId}/correction-drafts`,{draftId:randomUUID(),expectedInboxVersion:inbox.version});expect(created.statusCode,created.body).toBe(201);const draft=ApprovalCorrectionResponseSchema.parse(created.json());
 const payload={...draft.draft.payload,rows:draft.draft.payload.rows.map(row=>({rowId:row.rowId,name:row.name,gender:'FEMALE',phone:row.phone,document:{action:'KEEP'}}))};const saved=await write('/approval-correction-drafts/'+draft.draft.id,{expectedInboxVersion:inbox.version,expectedDraftVersion:draft.draft.version,payload},front,'PUT');expect(saved.statusCode,saved.body).toBe(200);const ready=ApprovalCorrectionResponseSchema.parse(saved.json());expect(ready.canCreate).toBe(true);const before=await revisions(inboxId);await mapping(f,false,1);
 const current=ApprovalResponseSchema.parse((await read('/approvals/'+inboxId)).json()).approval;expect(current.allowedActions).not.toContain('CREATE');expect(current.allowedActions).not.toContain('CORRECT');expect(current.allowedActions).not.toContain('RETRY_FETCH');expect(ApprovalCorrectionResponseSchema.parse((await read('/approval-correction-drafts/'+draft.draft.id)).json()).canCreate).toBe(false);
 expect((await write(`/approvals/${inboxId}/correction-drafts`,{draftId:randomUUID(),expectedInboxVersion:inbox.version})).statusCode).toBe(409);expect((await write('/approval-correction-drafts/'+draft.draft.id,{expectedInboxVersion:inbox.version,expectedDraftVersion:ready.draft.version,payload},front,'PUT')).statusCode).toBe(409);expect((await write(`/approvals/${inboxId}/create-reservation`,{expectedInboxVersion:inbox.version,draftId:draft.draft.id,draftVersion:ready.draft.version})).statusCode).toBe(409);expect(await revisions(inboxId)).toEqual(before);expect((await box(inboxId)).reservation_id).toBeNull();
});
it('[APR-08] a queued backfill skips a template disabled after its snapshot without calling the listing provider',async()=>{
 const f=fixture();await mapping(f);const id=randomUUID();await app.runtime.db.insertInto('approval_backfill').values({id,scope_id:scopeId,actor_id:staff.admin,from_at:'2026-10-01T00:00:00Z',to_at:'2026-10-04T00:00:00Z',template_ids:[f.form.templateId]}).execute();await mapping(f,false,1);const list=vi.spyOn(app.runtime.approvals!.provider,'listInstances');try{await processApprovalBackfill(app.runtime,id);expect(list).not.toHaveBeenCalled();expect(await app.runtime.db.selectFrom('approval_backfill').selectAll().where('id','=',id).executeTakeFirstOrThrow()).toMatchObject({state:'COMPLETED',scanned_count:0,received_count:0});}finally{list.mockRestore();}
});
it('[APR-01][APR-04][NTF-01] template disable and explicit reactivation retain unchanged issue deduplication',async()=>{
 const f=fixture();syntheticApprovalRows(f.form)[0]!.cells.find(cell=>cell.key==='gender')!.value='';await mapping(f);const {inboxId}=await acceptApprovalEvent(app.runtime,f.event);await processApprovalInbox(app.runtime,inboxId);const initial=await box(inboxId);expect(await attention(inboxId)).toHaveLength(1);
 await mapping(f,false,1);await acceptApprovalEvent(app.runtime,{...f.event,eventId:randomUUID()});const ignored=await box(inboxId);expect(ignored).toMatchObject({processing_state:'IGNORED',mapping_id:null,mapping_version:null,issues:initial.issues});expect(ApprovalResponseSchema.parse((await read('/approvals/'+inboxId)).json()).approval.needsAttention).toBe(false);
 await mapping(f,true,2);await backfill(f);await processApprovalInbox(app.runtime,inboxId);expect(await box(inboxId)).toMatchObject({processing_state:'NEEDS_ACTION',issues:initial.issues,reservation_id:null});expect(await attention(inboxId)).toHaveLength(1);
});
it('[APR-04][APR-08] an explicit manual ignore before initial fetch is preserved by ordinary events and backfill',async()=>{
 const f=fixture();await mapping(f);const {inboxId}=await acceptApprovalEvent(app.runtime,f.event),current=await box(inboxId);const ignored=await write(`/approvals/${inboxId}/ignore`,{expectedVersion:current.version,reason:'合成申请人工忽略'});expect(ignored.statusCode,ignored.body).toBe(200);expect(await box(inboxId)).toMatchObject({processing_state:'IGNORED',mapping_id:f.mappingId,mapping_version:1});
 const before=await revisions(inboxId),get=vi.spyOn(app.runtime.approvals!.provider,'getInstance');try{await acceptApprovalEvent(app.runtime,{...f.event,eventId:randomUUID()});await backfill(f);await processApprovalInbox(app.runtime,inboxId);expect(get).not.toHaveBeenCalled();expect(await revisions(inboxId)).toEqual(before);expect(await box(inboxId)).toMatchObject({processing_state:'IGNORED',reservation_id:null,mapping_id:f.mappingId});}finally{get.mockRestore();}
});
it('[APR-01][APR-08] previously failed encryption receipt becomes terminal metadata-only after its worker filters the disabled template',async()=>{
 const f=fixture();await mapping(f);await expect(acceptApprovalEvent({...app.runtime,approvals:undefined},f.event)).rejects.toMatchObject({code:'PERSONAL_DATA_UNAVAILABLE'});const current=await app.runtime.db.selectFrom('approval_inbox').selectAll().where('scope_id','=',scopeId).where('instance_id','=',f.form.instanceId).executeTakeFirstOrThrow();await mapping(f,false,1);await processApprovalInbox(app.runtime,current.id);await mapping(f,true,2);
 await acceptApprovalEvent(app.runtime,f.event);expect(await revisions(current.id)).toHaveLength(0);expect(await box(current.id)).toMatchObject({processing_state:'IGNORED',mapping_id:null});await backfill(f);await processApprovalInbox(app.runtime,current.id);expect((await box(current.id)).processing_state).toBe('CREATED');const before=await revisions(current.id);await acceptApprovalEvent(app.runtime,f.event);expect(await revisions(current.id)).toEqual(before);
});
it('[APR-01][APR-07][NTF-01] old recommendation job after template disable creates no new attention or payload',async()=>{
 const f=fixture();await mapping(f);const {inboxId}=await acceptApprovalEvent(app.runtime,f.event);await processApprovalInbox(app.runtime,inboxId);const before=await revisions(inboxId),notices=await attention(inboxId),current=await box(inboxId);await mapping(f,false,1);await processApprovalInbox(app.runtime,inboxId,'RECOMMEND');expect(await revisions(inboxId)).toEqual(before);expect(await attention(inboxId)).toEqual(notices);expect((await box(inboxId)).version).toBe(current.version);
});
it('[APR-01][APR-08] a fake backfill event ID cannot reopen metadata-only ignored state after mapping enables',async()=>{
 const f=fixture(),{inboxId}=await acceptApprovalEvent(app.runtime,f.event);await mapping(f);await acceptApprovalEvent(app.runtime,{...f.event,eventId:'backfill:'+randomUUID()});const get=vi.spyOn(app.runtime.approvals!.provider,'getInstance');try{await processApprovalInbox(app.runtime,inboxId);expect(get).not.toHaveBeenCalled();expect(await box(inboxId)).toMatchObject({processing_state:'IGNORED',reservation_id:null});expect(await revisions(inboxId)).toHaveLength(0);}finally{get.mockRestore();}
});
it('[APR-01][APR-08] Stream acknowledges an unknown template only after its metadata commit, without queue or payload',async()=>{
 const f=fixture(),simulator=createApprovalStreamSimulator({acknowledgementFailures:1}),observed:number[]=[];simulator.push(f.event);simulator.push(f.event);
 const provider={async connect(input:Parameters<typeof simulator.connect>[0]){const connection=await simulator.connect(input);return{close:()=>connection.close(),events:(async function*(){for await(const delivery of connection.events)yield{event:delivery.event,ack:async()=>{observed.push((await app.runtime.db.selectFrom('approval_event').select('id').where('scope_id','=',scopeId).where('event_id','=',f.event.eventId).where('payload_revision_id','is',null).where('safe_error_code','=','APPROVAL_TEMPLATE_IGNORED').execute()).length);await delivery.ack();}};})()};}};
 const send=vi.spyOn(app.runtime.boss,'send'),runner=startApprovalStream(app.runtime,{provider,reconnectDelayMs:10});try{await vi.waitFor(()=>expect(simulator.snapshot().acknowledged).toBe(2),{timeout:10000,interval:10});expect(observed.length).toBeGreaterThanOrEqual(3);expect(observed.every(count=>count===1)).toBe(true);expect(send).not.toHaveBeenCalled();const current=await app.runtime.db.selectFrom('approval_inbox').selectAll().where('scope_id','=',scopeId).where('instance_id','=',f.form.instanceId).executeTakeFirstOrThrow();expect(await revisions(current.id)).toHaveLength(0);expect(await attention(current.id)).toHaveLength(0);}finally{send.mockRestore();await runner.stop();}
});
it('[APR-04][APR-08] worker, correction and mapping writer use a safe PostgreSQL lock order, including a wrong-template settings request',async()=>{
 const f=fixture();syntheticApprovalRows(f.form)[0]!.cells.find(cell=>cell.key==='gender')!.value='';await mapping(f);const {inboxId}=await acceptApprovalEvent(app.runtime,f.event);await processApprovalInbox(app.runtime,inboxId);const current=await box(inboxId),connection=await app.runtime.pool.connect();let processing:Promise<void>|undefined,correction:ReturnType<typeof write>|undefined,settings:Promise<number>|undefined;
 try{await connection.query('BEGIN');const pid=(await connection.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;await connection.query('SELECT id FROM approval_inbox WHERE id=$1 FOR UPDATE',[inboxId]);processing=processApprovalInbox(app.runtime,inboxId);
  await vi.waitFor(async()=>{const waiting=await sql<{count:string}>`select count(*) from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid)) and query like '%approval_inbox%'`.execute(app.runtime.db);expect(Number(waiting.rows[0]!.count)).toBeGreaterThanOrEqual(1);},{timeout:5000,interval:10});
  const wrong=await write('/approval-mappings/'+f.mappingId,{expectedVersion:1,mapping:{...syntheticApprovalMapping,templateId:'different-template-'+randomUUID()}},admin,'PUT');expect(wrong.statusCode,wrong.body).toBe(409);
  correction=write(`/approvals/${inboxId}/correction-drafts`,{draftId:randomUUID(),expectedInboxVersion:current.version});settings=mapping(f,false,1);
  await vi.waitFor(async()=>{const waiting=await sql<{count:string}>`select count(*) from pg_stat_activity where cardinality(pg_blocking_pids(pid))>0 and query like 'select pg_advisory_xact_lock%'`.execute(app.runtime.db);expect(Number(waiting.rows[0]!.count)).toBeGreaterThanOrEqual(1);},{timeout:5000,interval:10});
  await connection.query('COMMIT');await Promise.all([processing,settings]);expect((await correction).statusCode).toBe(409);expect(await box(inboxId)).toMatchObject({processing_state:'IGNORED',claim_token:null,reservation_id:null});
 }finally{await connection.query('ROLLBACK');connection.release();await Promise.allSettled([processing,correction,settings]);}
});
it('[APR-04][NTF-01] attention filters and paginated DTOs agree for disabled pending, created and ignored historical issues',async()=>{
 const inventory={building:randomUUID(),floor:randomUUID(),type:randomUUID(),room:randomUUID(),bed:randomUUID()},closureIds:string[]=[];
 try{
  await app.runtime.db.transaction().execute(async db=>{
   await db.insertInto('building').values({id:inventory.building,name:'合成审批分页楼'+syntheticLabel(inventory.building),key_mode:'NONE'}).execute();
   await db.insertInto('floor').values({id:inventory.floor,building_id:inventory.building,name:'合成审批分页层'}).execute();
   await db.insertInto('room_type').values({id:inventory.type,name:'合成审批分页房型'+syntheticLabel(inventory.type),default_bed_count:1,gender_policy:'FEMALE'}).execute();
   await db.insertInto('room').values({id:inventory.room,building_id:inventory.building,floor_id:inventory.floor,room_type_id:inventory.type,number:'合成审批分页房',kind:'GUEST'}).execute();
   await db.insertInto('bed').values({id:inventory.bed,room_id:inventory.room,label:'合成审批分页床'}).execute();
  });
 const pending=fixture();syntheticApprovalRows(pending.form)[0]!.cells.find(cell=>cell.key==='gender')!.value='';await mapping(pending);const p=await acceptApprovalEvent(app.runtime,pending.event);await processApprovalInbox(app.runtime,p.inboxId);await mapping(pending,false,1);
 // The integration project shares a database. Close every candidate room for a
 // date after all existing stays, so genuine shortage never relies on file order.
 const during=(await sql<{from:string;lastNight:string;to:string}>`select to_char(first_day,'YYYY-MM-DD') as "from",to_char(first_day+1,'YYYY-MM-DD') as "lastNight",to_char(first_day+2,'YYYY-MM-DD') as "to" from (select greatest(date '2088-12-01',max(upper(during))) as first_day from room_stay where active) available_date`.execute(app.runtime.db)).rows[0]!;
 const rooms=await app.runtime.db.selectFrom('room').select('id').where('archived_at','is',null).execute();
 const closures=rooms.map(room=>({id:randomUUID(),room_id:room.id,during:`[${during.from},${during.to})`,type:'OTHER' as const,reason:'合成审批分页缺房条件',created_by:staff.admin}));closureIds.push(...closures.map(closure=>closure.id));
 await app.runtime.db.insertInto('room_closure').values(closures).execute();
 const created=fixture();created.form.fields.find(field=>field.key==='start')!.value=during.from;created.form.fields.find(field=>field.key==='end')!.value=during.lastNight;await mapping(created);const c=await acceptApprovalEvent(app.runtime,created.event);await processApprovalInbox(app.runtime,c.inboxId);expect((await box(c.inboxId)).issues).toEqual(expect.arrayContaining([expect.objectContaining({code:'ROOM_SHORTAGE'})]));await mapping(created,false,1);
 const ignored=fixture();syntheticApprovalRows(ignored.form)[0]!.cells.find(cell=>cell.key==='gender')!.value='';await mapping(ignored);const i=await acceptApprovalEvent(app.runtime,ignored.event);await processApprovalInbox(app.runtime,i.inboxId);await mapping(ignored,false,1);await acceptApprovalEvent(app.runtime,{...ignored.event,eventId:randomUUID()});
 async function pages(query:string,attention:boolean){const seen=new Set<string>();let cursor:string|null=null;for(let page=0;page<100;page++){const result=await read('/approvals?limit=1&'+query+(cursor?'&cursor='+cursor:''));expect(result.statusCode,result.body).toBe(200);const response=ApprovalsResponseSchema.parse(result.json());for(const row of response.approvals){expect(row.needsAttention).toBe(attention);expect(seen.has(row.id)).toBe(false);seen.add(row.id);if(cursor)expect(row.id>cursor).toBe(true);}if(response.nextCursor===null)return seen;cursor=response.nextCursor;}throw new Error('SYNTHETIC_PAGINATION_BOUND_EXCEEDED');}
 const yes=await pages('needsAttention=true',true),no=await pages('needsAttention=false',false),hidden=await pages('state=IGNORED&needsAttention=false',false);expect(yes.has(p.inboxId)||yes.has(c.inboxId)||yes.has(i.inboxId)).toBe(false);expect(no.has(p.inboxId),'disabled pending is not actionable').toBe(true);expect(no.has(c.inboxId),'disabled created is not actionable').toBe(true);expect(no.has(i.inboxId),'default excludes ignored').toBe(false);expect(hidden.has(i.inboxId),'explicit ignored with historical issues is not actionable').toBe(true);
 }finally{
  await app.runtime.db.transaction().execute(async db=>{
   if(closureIds.length)await db.deleteFrom('room_closure').where('id','in',closureIds).execute();
   await db.deleteFrom('bed').where('id','=',inventory.bed).execute();
   await db.deleteFrom('room').where('id','=',inventory.room).execute();
   await db.deleteFrom('floor').where('id','=',inventory.floor).execute();
   await db.deleteFrom('room_type').where('id','=',inventory.type).execute();
   await db.deleteFrom('building').where('id','=',inventory.building).execute();
  });
 }
});

it('[APR-03][APR-04][APR-05] updated enabled mapping allows cached reparse while stale corrections remain blocked',async()=>{
 const f=fixture();f.form.fields=f.form.fields.filter(field=>!['start','end','days'].includes(field.key));f.form.fields.push({key:'period',label:'Synthetic date range',componentType:'DDDateRangeField',value:['2099-12-01','2099-12-02','2']});
 await mapping(f);const {inboxId}=await acceptApprovalEvent(app.runtime,f.event);await processApprovalInbox(app.runtime,inboxId);const inbox=await box(inboxId);expect(inbox).toMatchObject({processing_state:'NEEDS_ACTION',source_state:'AGREED',mapping_version:1,reservation_id:null});
 const response=await write('/approvals/'+inboxId+'/correction-drafts',{draftId:randomUUID(),expectedInboxVersion:inbox.version});expect(response.statusCode,response.body).toBe(201);const draft=ApprovalCorrectionResponseSchema.parse(response.json());
 const payload={...draft.draft.payload,startDate:'2099-12-01',lastNight:'2099-12-02',declaredDuration:2,rows:draft.draft.payload.rows.map(row=>({rowId:row.rowId,name:row.name,gender:row.gender,phone:row.phone,document:{action:'KEEP'}}))};
 const saved=await write('/approval-correction-drafts/'+draft.draft.id,{expectedInboxVersion:inbox.version,expectedDraftVersion:draft.draft.version,payload},front,'PUT');expect(saved.statusCode,saved.body).toBe(200);const ready=ApprovalCorrectionResponseSchema.parse(saved.json());expect(ready.canCreate).toBe(true);
 const before=await revisions(inboxId),changed=await write('/approval-mappings/'+f.mappingId,{expectedVersion:1,mapping:{...syntheticApprovalMapping,templateId:f.form.templateId,fields:{dateRange:{key:'period'},table:{key:'people'}}}},admin,'PUT');expect(changed.statusCode,changed.body).toBe(200);expect(changed.json()).toMatchObject({mapping:{version:2,enabled:true}});
 const detail=ApprovalResponseSchema.parse((await read('/approvals/'+inboxId)).json()).approval;expect(detail.mappingVersion).toBe(1);expect(detail.allowedActions).not.toContain('CORRECT');expect(detail.allowedActions).not.toContain('CREATE');
 expect(ApprovalCorrectionResponseSchema.parse((await read('/approval-correction-drafts/'+draft.draft.id)).json()).canCreate).toBe(false);
 for(const rejected of [await write('/approvals/'+inboxId+'/correction-drafts',{draftId:randomUUID(),expectedInboxVersion:inbox.version}),await write('/approval-correction-drafts/'+draft.draft.id,{expectedInboxVersion:inbox.version,expectedDraftVersion:ready.draft.version,payload},front,'PUT'),await write('/approvals/'+inboxId+'/create-reservation',{expectedInboxVersion:inbox.version,draftId:draft.draft.id,draftVersion:ready.draft.version})]){expect(rejected.statusCode,rejected.body).toBe(409);expect(rejected.json()).toMatchObject({code:'APPROVAL_DRAFT_STALE'});}
 expect((await app.runtime.db.selectFrom('approval_correction_draft').select('consumed_at').where('id','=',draft.draft.id).executeTakeFirstOrThrow()).consumed_at).toBeNull();expect(await revisions(inboxId)).toEqual(before);
 expect(detail.allowedActions).toContain('RETRY_PARSE');const listed=ApprovalsResponseSchema.parse((await read('/approvals?limit=100')).json()).approvals.find(row=>row.id===inboxId);expect(listed?.allowedActions).toContain('RETRY_PARSE');expect(listed?.allowedActions).not.toContain('CORRECT');expect(listed?.allowedActions).not.toContain('CREATE');
 const get=vi.spyOn(app.runtime.approvals!.provider,'getInstance');try{
  const retry=await write('/approvals/'+inboxId+'/retry',{expectedVersion:detail.version,phase:'PARSE'});expect(retry.statusCode,retry.body).toBe(202);await processApprovalInbox(app.runtime,inboxId,'PARSE');
  const reparsed=ApprovalResponseSchema.parse((await read('/approvals/'+inboxId)).json()).approval;expect(reparsed).toMatchObject({processingState:'CREATED',mappingVersion:2,parsed:{during:{from:'2099-12-01',to:'2099-12-03'},computedNights:2,declaredDuration:2}});expect(reparsed.reservation).not.toBeNull();expect(get).not.toHaveBeenCalled();
  const after=await revisions(inboxId);for(const old of before)expect(after.find(revision=>revision.id===old.id)).toEqual(old);
  expect(ApprovalCorrectionResponseSchema.parse((await read('/approval-correction-drafts/'+draft.draft.id)).json()).canCreate).toBe(false);expect((await app.runtime.db.selectFrom('approval_correction_draft').select('consumed_at').where('id','=',draft.draft.id).executeTakeFirstOrThrow()).consumed_at).toBeNull();
  await processApprovalInbox(app.runtime,inboxId,'PARSE');expect((await box(inboxId)).reservation_id).toBe(reparsed.reservation!.id);expect(await app.runtime.db.selectFrom('audit_event').select('id').where('action','=','reservation.created.from_approval').where('entity_id','=',reparsed.reservation!.id).execute()).toHaveLength(1);
 }finally{get.mockRestore();}
});
it.each(['DISABLED','FILTERED'] as const)('[APR-04][APR-08] mapping reparse stays unavailable for %s templates',async state=>{
 const f=fixture();syntheticApprovalRows(f.form)[0]!.cells.find(cell=>cell.key==='gender')!.value='';await mapping(f);const {inboxId}=await acceptApprovalEvent(app.runtime,f.event);await processApprovalInbox(app.runtime,inboxId);await mapping(f,false,1);
 if(state==='FILTERED'){await processApprovalInbox(app.runtime,inboxId);await mapping(f,true,2);expect((await box(inboxId)).processing_state).toBe('IGNORED');}
 const before=await box(inboxId),payloads=await revisions(inboxId),notices=await attention(inboxId),get=vi.spyOn(app.runtime.approvals!.provider,'getInstance');try{
  const detail=ApprovalResponseSchema.parse((await read('/approvals/'+inboxId)).json()).approval;expect(detail.allowedActions).not.toContain('RETRY_PARSE');expect(detail.allowedActions).not.toContain('CORRECT');expect(detail.allowedActions).not.toContain('CREATE');
  const retry=await write('/approvals/'+inboxId+'/retry',{expectedVersion:detail.version,phase:'PARSE'});expect(retry.statusCode,retry.body).toBe(409);expect(retry.json()).toMatchObject({code:'APPROVAL_TEMPLATE_IGNORED'});expect(await box(inboxId)).toEqual(before);expect(await revisions(inboxId)).toEqual(payloads);expect(await attention(inboxId)).toEqual(notices);expect(get).not.toHaveBeenCalled();
 }finally{get.mockRestore();}
});
