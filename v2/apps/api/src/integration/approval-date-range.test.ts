import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { APPROVAL_ISSUE_MESSAGES, ApprovalMappingResponseSchema, ApprovalMappingsResponseSchema, ApprovalOperationReceiptSchema, ApprovalResponseSchema, ApprovalCorrectionResponseSchema, ReservationResponseSchema } from '@hms/contracts';
import type { ProviderApprovalEvent, ProviderApprovalForm, ProviderApprovalTableRow } from '@hms/contracts/server';
import type { EncryptedApprovalPayload } from '@hms/domain/server';
import { createDevelopmentApplication } from '../dev-application.js';
import { acceptApprovalEvent, processApprovalInbox } from '../approval-processing.js';
import { approvalJson, loadApprovalPayload, saveApprovalRevision } from '../approval-common.js';
import { asJson } from '../inventory-common.js';

const origin='http://127.0.0.1:5173',scopeId=randomUUID();
const adminId='00000000-0000-4000-8000-000000000001';
type WireScalar=string|number|boolean|null;
type WireForm=Omit<ProviderApprovalForm,'fields'>&{fields:{key:string;label:string;componentType:string;value:WireScalar|WireScalar[]|ProviderApprovalTableRow[]}[]};
const forms=new Map<string,WireForm>();
let app:Awaited<ReturnType<typeof createDevelopmentApplication>>,cookie:string,csrf:string;
beforeAll(async()=>{
 app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin,secureCookies:false,developmentKey:'synthetic-date-range-session-key',outboxQueue:'test.outbox.'+randomUUID(),approvalQueue:'test.approval.'+randomUUID(),personalData:integrationPersonalDataConfig(),approvals:{scopeId,activeKeyVersion:'test',encryptionKeys:{test:Buffer.alloc(32,104)},fingerprintKey:Buffer.alloc(32,105),provider:{getInstance:async({instanceId})=>{
  const form=forms.get(instanceId);if(!form)throw new Error('SYNTHETIC_FORM_MISSING');
  return structuredClone(form) as ProviderApprovalForm;
 },listInstances:async()=>({instanceIds:[],nextCursor:null})}}});
 const login=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId:adminId}});expect(login.statusCode).toBe(201);cookie=login.cookies.map(entry=>`${entry.name}=${entry.value}`).join('; ');csrf=login.json<{csrfToken:string}>().csrfToken;
});
afterAll(async()=>{await app?.close();});
function read(url:string){return app.app.inject({url:'/api'+url,headers:{cookie}});}
function write(url:string,payload:object,method:'PUT'|'POST'='PUT',key:string=randomUUID()){return app.app.inject({method,url:'/api'+url,payload,headers:{cookie,origin,'x-csrf-token':csrf,'idempotency-key':key}});}
function mapping(kind:'SEPARATE'|'RANGE',templateId:string=randomUUID()){
 return {templateId,enabled:true,fields:kind==='RANGE'?{dateRange:{key:'period'},table:{key:'people'}}:{startDate:{key:'start'},lastNight:{key:'end'},duration:{key:'days'},table:{key:'people'}},columns:{name:{key:'name'},document:{key:'document'},gender:{key:'gender'},phone:{key:'phone'}},dateFormat:'YYYY-MM-DD',genderAliases:{male:['男'],female:['女']},referrerSource:'ACTUAL_SUBMITTER',documentType:'CN_ID'};
}
async function saveMapping(input:ReturnType<typeof mapping>,id:string=randomUUID(),expectedVersion=0,key:string=randomUUID()){
 const response=await write('/approval-mappings/'+id,{expectedVersion,mapping:input},'PUT',key);expect(response.statusCode,response.body).toBe(200);return ApprovalMappingResponseSchema.parse(response.json()).mapping;
}
function fixture(templateId:string,range:WireScalar[]|null=['2060-10-01','2060-10-02','2'],rows:readonly Record<string,WireScalar>[]=[{name:'合成范围住客',document:'',gender:'男',phone:''}]):WireForm{
 const form:WireForm={instanceId:randomUUID(),templateId,finalAction:'AGREE',submittedAt:'2026-10-03T00:00:00Z',submitter:{userId:'synthetic-submit',name:'合成代提人'},onBehalfSubject:null,fields:[
  {key:'start',label:'开始日期',componentType:'DDDateField',value:'2060-10-01'},
  {key:'end',label:'结束日期',componentType:'DDDateField',value:'2060-10-02'},
  {key:'days',label:'住宿时长',componentType:'NumberField',value:'2'},
  ...(range===null?[]:[{key:'period',label:'入住日期范围',componentType:'DDDateRangeField',value:range}]),
  {key:'people',label:'人员名单',componentType:'TableField',value:rows.map((row,index)=>({sourceRowKey:'source-'+(index+1),originalRowNumber:index+1,cells:Object.entries(row).map(([key,value])=>({key,label:key,componentType:'TextField',value}))}))},
 ],raw:{synthetic:true,range}};
 forms.set(form.instanceId,form);return form;
}
async function process(form:WireForm){
 const event:ProviderApprovalEvent={scopeId,eventId:randomUUID(),messageId:randomUUID(),instanceId:form.instanceId,templateId:form.templateId,action:'AGREE',occurredAt:new Date().toISOString(),raw:{synthetic:true}};
 const {inboxId}=await acceptApprovalEvent(app.runtime,event);await processApprovalInbox(app.runtime,inboxId);
 const response=await read('/approvals/'+inboxId);expect(response.statusCode,response.body).toBe(200);return ApprovalResponseSchema.parse(response.json()).approval;
}
async function expectCreated(approval:Awaited<ReturnType<typeof process>>,count=1){
 expect(approval.processingState).toBe('CREATED');expect(approval.reservation).not.toBeNull();expect(approval.parsed).toMatchObject({during:{from:'2060-10-01',to:'2060-10-03'},computedNights:2});
 const response=await read('/reservations/'+approval.reservation!.id);expect(response.statusCode,response.body).toBe(200);const reservation=ReservationResponseSchema.parse(response.json()).reservation;
 expect(reservation).toMatchObject({source:'DINGTALK',mode:'PERSON',during:{from:'2060-10-01',to:'2060-10-03'}});expect(reservation.members).toHaveLength(count);expect(reservation.stays).toHaveLength(0);return reservation;
}

describe('APR-05 date source persistence and real PostgreSQL pipeline',()=>{
 it('APR-05 legacy separate-field JSON and historical mapping receipt remain readable and create unchanged dates',async()=>{
  const input=mapping('SEPARATE'),id=randomUUID(),key=randomUUID();const saved=await saveMapping(input,id,0,key);
  const persisted=await app.runtime.db.selectFrom('approval_mapping').select('mapping').where('id','=',id).executeTakeFirstOrThrow();expect(persisted.mapping).toEqual(input);
  const list=await read('/approval-mappings');expect(list.statusCode).toBe(200);expect(ApprovalMappingsResponseSchema.parse(list.json()).mappings.find(row=>row.id===id)).toEqual(saved);
  const receipt=await read('/approvals/operations/'+key);expect(ApprovalOperationReceiptSchema.parse(receipt.json())).toMatchObject({state:'COMPLETED',status:200,body:{mapping:saved}});
  await expectCreated(await process(fixture(input.templateId,null)));
 });
 it('APR-05 range mapping saves and reads exact JSON, replays one receipt, and rejects a competing stale update',async()=>{
  const input=mapping('RANGE'),id=randomUUID(),key=randomUUID(),saved=await saveMapping(input,id,0,key);
  expect(await saveMapping(input,id,0,key)).toEqual(saved);
  expect((await app.runtime.db.selectFrom('approval_mapping').select('mapping').where('id','=',id).executeTakeFirstOrThrow()).mapping).toEqual(input);
  const list=await read('/approval-mappings');expect(ApprovalMappingsResponseSchema.parse(list.json()).mappings.find(row=>row.id===id)).toEqual(saved);
  const receipt=await read('/approvals/operations/'+key);expect(ApprovalOperationReceiptSchema.parse(receipt.json())).toMatchObject({state:'COMPLETED',status:200,body:{mapping:saved}});
  const results=await Promise.all([write('/approval-mappings/'+id,{expectedVersion:1,mapping:input}),write('/approval-mappings/'+id,{expectedVersion:1,mapping:input})]);expect(results.map(result=>result.statusCode).sort()).toEqual([200,409]);
  expect((await app.runtime.db.selectFrom('approval_mapping').select('version').where('id','=',id).executeTakeFirstOrThrow()).version).toBe(2);
 });
 it('APR-05 provider retains an unused DDDateRangeField when an existing separate-field mapping is selected',async()=>{
  const input=mapping('SEPARATE');await saveMapping(input);await expectCreated(await process(fixture(input.templateId)));
 });
 it('APR-03 APR-05 a range with string duration creates the complete six-person order once with last-night plus one and no automatic allocation',async()=>{
  const input=mapping('RANGE');await saveMapping(input);const form=fixture(input.templateId,undefined,Array.from({length:6},(_,index)=>({name:'合成范围住客'+(index+1),document:'',gender:index%2?'女':'男',phone:''})));
  form.fields=form.fields.filter(field=>!['start','end','days'].includes(field.key));
  const approval=await process(form),reservation=await expectCreated(approval,6);expect(approval.parsed?.declaredDuration).toBe(2);
  const again=await process(form);expect(again.reservation?.id).toBe(reservation.id);expect(again.rows.map(row=>row.memberId)).toEqual(approval.rows.map(row=>row.memberId));
  expect(await app.runtime.db.selectFrom('audit_event').select('id').where('action','=','reservation.created.from_approval').where('entity_id','=',reservation.id).execute()).toHaveLength(1);
 });
});

it.each([
 ['missing',['2060-10-01','2060-10-02'],'DURATION_MISSING'],
 ['invalid',['2060-10-01','2060-10-02','two'],'DURATION_INVALID'],
 ['mismatched',['2060-10-01','2060-10-02','99'],'DURATION_MISMATCH'],
] as const)('APR-05 %s duration is a nonblocking warning and cannot replace the authoritative date range',async(_label,range,code)=>{
 const input=mapping('RANGE');await saveMapping(input);const approval=await process(fixture(input.templateId,[...range]));await expectCreated(approval);
 expect(approval.issues).toEqual(expect.arrayContaining([expect.objectContaining({code,severity:'WARNING',blocks:'NONE',field:'duration'})]));
});

it.each([
 [['not-a-date','2060-10-02','2'],'APPROVAL_DATE_INVALID'],
 [['2060-10-03','2060-10-02','2'],'APPROVAL_DATE_ORDER'],
 [['9999-12-31','9999-12-31','1'],'APPROVAL_DATE_OVERFLOW'],
] as const)('APR-04 APR-05 invalid range %j is retained as a protected correctable source without any order',async(range,code)=>{
 const input=mapping('RANGE');await saveMapping(input);const form=fixture(input.templateId,[...range]),approval=await process(form);
 expect(approval).toMatchObject({processingState:'NEEDS_ACTION',reservation:null});expect(approval.issues.map(issue=>issue.code)).toContain(code);expect(approval.issues.map(issue=>issue.code)).not.toContain('APPROVAL_DETAILS_UNAVAILABLE');expect(approval.rows).toHaveLength(1);
 const inbox=await app.runtime.db.selectFrom('approval_inbox').selectAll().where('id','=',approval.id).executeTakeFirstOrThrow();expect(inbox.source_revision_id).not.toBeNull();expect(inbox.normalized_revision_id).not.toBeNull();
 const response=await write(`/approvals/${approval.id}/correction-drafts`,{draftId:randomUUID(),expectedInboxVersion:approval.version},'POST');expect(response.statusCode,response.body).toBe(201);expect(ApprovalCorrectionResponseSchema.parse(response.json()).canCreate).toBe(false);
});

it('APR-04 APR-05 a roster selector pointing at the date range cannot create fake source rows or a FETCH/server failure',async()=>{
 const input=mapping('RANGE');input.fields.table={key:'period'};await saveMapping(input);const approval=await process(fixture(input.templateId));
 expect(approval).toMatchObject({processingState:'NEEDS_ACTION',reservation:null,rows:[]});expect(approval.issues.map(issue=>issue.code)).toContain('APPROVAL_FIELD_MISSING');expect(approval.issues.map(issue=>issue.code)).not.toContain('APPROVAL_DETAILS_UNAVAILABLE');
 const inbox=await app.runtime.db.selectFrom('approval_inbox').selectAll().where('id','=',approval.id).executeTakeFirstOrThrow();expect(inbox.source_revision_id).not.toBeNull();
 expect(await app.runtime.db.selectFrom('approval_row_map').select('row_id').where('inbox_id','=',approval.id).execute()).toHaveLength(0);
 expect(await app.runtime.db.selectFrom('approval_attempt').select('id').where('inbox_id','=',approval.id).where('phase','=','FETCH').where('outcome','=','FAILED').execute()).toHaveLength(0);
});

it('APR-05 strict mapping alternatives reject mixed or absent date sources without a persisted mapping or success receipt',async()=>{
 for(const fields of [{...mapping('SEPARATE').fields,dateRange:{key:'period'}},{table:{key:'people'}}]){
  const input={...mapping('RANGE'),fields},id=randomUUID(),key=randomUUID(),response=await write('/approval-mappings/'+id,{expectedVersion:0,mapping:input},'PUT',key);
  expect(response.statusCode,response.body).toBe(400);expect(response.json()).toMatchObject({code:'VALIDATION_ERROR'});
  expect(await app.runtime.db.selectFrom('approval_mapping').select('id').where('id','=',id).execute()).toHaveLength(0);
  expect((await read('/approvals/operations/'+key)).json()).toEqual({state:'NOT_FOUND'});
 }
});

it('APR-04 APR-05 switching a persisted legacy mapping to range invalidates its old correction CAS and preserves immutable source rows',async()=>{
 const input=mapping('SEPARATE'),saved=await saveMapping(input),form=fixture(input.templateId,null,[{name:'合成待修正',document:'',gender:'',phone:''}]),approval=await process(form),draftId=randomUUID();
 const response=await write(`/approvals/${approval.id}/correction-drafts`,{draftId,expectedInboxVersion:approval.version},'POST');expect(response.statusCode,response.body).toBe(201);const old=ApprovalCorrectionResponseSchema.parse(response.json()).draft;
 await saveMapping(mapping('RANGE',input.templateId),saved.id,saved.version);
 const rejected=await write('/approval-correction-drafts/'+draftId,{expectedInboxVersion:old.inboxVersion,expectedDraftVersion:old.version,payload:{...old.payload,rows:old.payload.rows.map(row=>({rowId:row.rowId,name:row.name,gender:'MALE',phone:row.phone,document:{action:'KEEP'}}))}});
 expect(rejected.statusCode,rejected.body).toBe(409);expect(rejected.json()).toMatchObject({code:'APPROVAL_DRAFT_STALE'});
 const stored=await app.runtime.db.selectFrom('approval_correction_draft').selectAll().where('id','=',draftId).executeTakeFirstOrThrow();expect(stored).toMatchObject({version:old.version,source_revision_id:old.sourceRevisionId,consumed_at:null});
 form.fields.push({key:'period',label:'入住日期范围',componentType:'DDDateRangeField',value:['2060-10-01','2060-10-02','2']});
 const refreshed=await process(form);expect(refreshed.mappingVersion).toBe(saved.version+1);expect(refreshed.rows.map(row=>row.rowId)).toEqual(old.payload.rows.map(row=>row.rowId));
 const reread=await read('/approval-correction-drafts/'+draftId);expect(ApprovalCorrectionResponseSchema.parse(reread.json()).draft.sourceRevisionId).toBe(old.sourceRevisionId);
});

it('APR-04 APR-05 IDC-04 range date errors do not defer identity HMAC/gender checks or expose the first RAW revision and safe correction receipt',async()=>{
 const document=['999999','20000101','001','1'].join(''),input=mapping('RANGE');await saveMapping(input);
 const form=fixture(input.templateId,['bad-date','2060-10-02','2'],[{name:'合成证件核对',document,gender:'女',phone:''}]),approval=await process(form);
 expect(approval).toMatchObject({processingState:'NEEDS_ACTION',reservation:null});expect(approval.issues.map(issue=>issue.code)).toEqual(expect.arrayContaining(['APPROVAL_DATE_INVALID','APPROVAL_DOCUMENT_GENDER_MISMATCH']));
 const inbox=await app.runtime.db.selectFrom('approval_inbox').selectAll().where('id','=',approval.id).executeTakeFirstOrThrow(),revisions=await app.runtime.db.selectFrom('approval_payload_revision').selectAll().where('inbox_id','=',approval.id).orderBy('version').execute();
 const firstForm=revisions.find(revision=>revision.id===inbox.source_revision_id)!;expect(firstForm.kind).toBe('RAW');expect(firstForm.identity_fingerprints).toEqual([expect.objectContaining({type:'CN_ID',hmac:app.runtime.personalData!.identity.fingerprint('CN_ID',document),masked:expect.stringContaining('*')})]);
 expect(JSON.stringify(revisions)).not.toContain(document);expect(JSON.stringify(approval)).not.toContain(document);
 expect(app.runtime.approvals!.vault.decrypt(firstForm.payload_encrypted as unknown as EncryptedApprovalPayload,{scopeId,inboxId:approval.id,revisionId:firstForm.id,kind:'RAW'})).toEqual(form);
 const key=randomUUID(),response=await write(`/approvals/${approval.id}/correction-drafts`,{draftId:randomUUID(),expectedInboxVersion:approval.version},'POST',key);expect(response.statusCode,response.body).toBe(201);const draft=ApprovalCorrectionResponseSchema.parse(response.json()).draft;expect(draft.payload.rows[0]?.document).toMatchObject({protected:true,masked:expect.stringContaining('*')});
 const receipt=await read('/approvals/operations/'+key);expect(receipt.statusCode).toBe(200);expect(receipt.body).not.toContain(document);expect(ApprovalOperationReceiptSchema.parse(receipt.json())).toMatchObject({state:'COMPLETED',status:201});
 const audit=await app.runtime.db.selectFrom('audit_event').select('before_after').where('entity_id','in',[approval.id,draft.id]).execute(),outbox=await app.runtime.db.selectFrom('outbox').select('payload').where('payload','@>',{approvalId:approval.id}).execute();expect(JSON.stringify({audit,outbox})).not.toContain(document);expect(JSON.stringify(audit)).not.toContain('合成证件核对');
 const fixed=await write('/approval-correction-drafts/'+draft.id,{expectedInboxVersion:draft.inboxVersion,expectedDraftVersion:draft.version,payload:{...draft.payload,startDate:'2060-10-01',rows:draft.payload.rows.map(row=>({rowId:row.rowId,name:row.name,gender:'MALE',phone:row.phone,document:{action:'KEEP'}}))}});expect(fixed.statusCode,fixed.body).toBe(200);const ready=ApprovalCorrectionResponseSchema.parse(fixed.json());expect(ready.canCreate).toBe(true);
 const created=await write(`/approvals/${approval.id}/create-reservation`,{expectedInboxVersion:ready.draft.inboxVersion,draftId:ready.draft.id,draftVersion:ready.draft.version},'POST');expect(created.statusCode,created.body).toBe(201);await expectCreated(ApprovalResponseSchema.parse(created.json()).approval);
 expect(await app.runtime.db.selectFrom('approval_payload_revision').selectAll().where('id','=',firstForm.id).executeTakeFirstOrThrow()).toEqual(firstForm);
});

const legacyDurationCases=[
 {code:'DURATION_MISSING',range:['2060-10-01','2060-10-02'],message:'未填写住宿时长，按开始日期和最后住宿的一晚计算。'},
 {code:'DURATION_INVALID',range:['2060-10-01','2060-10-02','two'],message:'手填住宿时长无效，仍按有效住宿日期计算。'},
 {code:'DURATION_MISMATCH',range:['2060-10-01','2060-10-02','99'],message:'手填住宿时长与日期不一致，请核对；订单按日期计算。'},
] as const;
it.each(legacyDurationCases)('APR-04 APR-05 historical $code ciphertext, inbox and safe receipt survive neutral wording changes without rewriting history',async({code,range,message})=>{
 const input=mapping('RANGE');await saveMapping(input);const approval=await process(fixture(input.templateId,[...range],[{name:'合成历史文案',document:'',gender:'',phone:''}]));
 expect(approval.issues.find(issue=>issue.code===code)?.message).toBe(APPROVAL_ISSUE_MESSAGES[code]);expect(APPROVAL_ISSUE_MESSAGES[code]).not.toBe(message);
 const response=await write(`/approvals/${approval.id}/correction-drafts`,{draftId:randomUUID(),expectedInboxVersion:approval.version},'POST');expect(response.statusCode,response.body).toBe(201);const currentDraft=ApprovalCorrectionResponseSchema.parse(response.json()),key=randomUUID();
 const originalRevisions=await app.runtime.db.selectFrom('approval_payload_revision').selectAll().where('inbox_id','=',approval.id).orderBy('version').execute();
 const historical=await app.runtime.db.transaction().execute(async db=>{
  const inbox=await db.selectFrom('approval_inbox').selectAll().where('id','=',approval.id).forUpdate().executeTakeFirstOrThrow(),payload=await loadApprovalPayload(db,app.runtime,inbox,inbox.normalized_revision_id!);
  const oldPayload={...payload,issues:payload.issues.map(issue=>issue.code===code?{...issue,message}:issue)};
  const normalizedId=await saveApprovalRevision(db,app.runtime,inbox,'NORMALIZED',oldPayload,{mappingVersion:inbox.mapping_version,normalized:oldPayload});
  const correctionId=await saveApprovalRevision(db,app.runtime,inbox,'CORRECTION',oldPayload,{actorId:adminId,mappingVersion:inbox.mapping_version,normalized:oldPayload});
  await db.updateTable('approval_inbox').set({normalized_revision_id:normalizedId,issues:approvalJson(oldPayload.issues),version:inbox.version+1}).where('id','=',approval.id).execute();
  await db.updateTable('approval_correction_draft').set({payload_revision_id:correctionId,version:currentDraft.draft.version+1}).where('id','=',currentDraft.draft.id).execute();
  const receipt={...currentDraft,issues:oldPayload.issues};
  await db.insertInto('idempotency').values({actor_id:adminId,operation:'approval.correction.created:'+currentDraft.draft.id,key,request_hash:app.runtime.approvals!.vault.fingerprint({synthetic:'historical-duration-receipt'}),response:asJson(receipt),status_code:201}).execute();
  return {normalizedId,correctionId,receipt};
 });
 const results=await Promise.all([read('/approvals/'+approval.id),read('/approval-correction-drafts/'+currentDraft.draft.id),read('/approvals/operations/'+key)]);
 expect(results.map(result=>result.statusCode),'Historical inbox, normalized/correction ciphertext and receipt must remain readable').toEqual([200,200,200]);
 expect(ApprovalResponseSchema.parse(results[0]!.json()).approval.issues).toEqual(expect.arrayContaining([expect.objectContaining({code,message})]));
 expect(ApprovalCorrectionResponseSchema.parse(results[1]!.json()).issues).toEqual(expect.arrayContaining([expect.objectContaining({code,message})]));
 expect(ApprovalOperationReceiptSchema.parse(results[2]!.json())).toEqual({state:'COMPLETED',status:201,body:historical.receipt});
 expect(await app.runtime.db.selectFrom('approval_payload_revision').selectAll().where('id','in',originalRevisions.map(revision=>revision.id)).orderBy('version').execute()).toEqual(originalRevisions);
 const persisted=await app.runtime.db.selectFrom('approval_payload_revision').selectAll().where('id','in',[historical.normalizedId,historical.correctionId]).execute();
 for(const revision of persisted){const decoded=app.runtime.approvals!.vault.decrypt(revision.payload_encrypted as unknown as EncryptedApprovalPayload,{scopeId,inboxId:approval.id,revisionId:revision.id,kind:revision.kind});expect(JSON.stringify(decoded)).toContain(message);}
});
