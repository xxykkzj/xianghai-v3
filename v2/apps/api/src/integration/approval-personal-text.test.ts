import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ApprovalCorrectionResponseSchema, ApprovalResponseSchema } from '@hms/contracts';
import type { ProviderApprovalForm } from '@hms/contracts/server';
import { syntheticApprovalForm, syntheticApprovalMapping } from '../../../../packages/domain/test/helpers/approval-form.js';
import { createDevelopmentApplication } from '../dev-application.js';
import { acceptApprovalEvent, processApprovalInbox } from '../approval-processing.js';
import { loadApprovalPayload, saveApprovalRevision } from '../approval-common.js';
import { asJson } from '../inventory-common.js';
import { origin, staff, type Identity } from './team-test-fixtures.js';
const scopeId=randomUUID(),forms=new Map<string,ProviderApprovalForm>();
let app:Awaited<ReturnType<typeof createDevelopmentApplication>>,front:Identity;
beforeAll(async()=>{
 app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin,secureCookies:false,developmentKey:'synthetic-approval-personal-text-key',outboxQueue:'test.personal-text.outbox.'+randomUUID(),approvalQueue:'test.personal-text.approval.'+randomUUID(),personalData:integrationPersonalDataConfig(),approvals:{scopeId,activeKeyVersion:'test',encryptionKeys:{test:Buffer.alloc(32,84)},fingerprintKey:Buffer.alloc(32,85),provider:{getInstance:async({instanceId})=>{const form=forms.get(instanceId);if(!form)throw new Error('SYNTHETIC_PROVIDER_UNAVAILABLE');return form;},listInstances:async()=>({instanceIds:[],nextCursor:null})}}});
 await app.runtime.db.insertInto('approval_mapping').values({id:randomUUID(),scope_id:scopeId,template_id:syntheticApprovalMapping.templateId,mapping:asJson({...syntheticApprovalMapping,documentType:'PASSPORT'}),created_by:staff.admin,updated_by:staff.admin}).execute();
 const login=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId:staff.front}});expect(login.statusCode).toBe(201);front={cookie:login.cookies.map(c=>`${c.name}=${c.value}`).join('; '),csrf:login.json<{csrfToken:string}>().csrfToken};
});
afterAll(async()=>app?.close());
const read=(url:string)=>app.app.inject({url:'/api'+url,headers:{cookie:front.cookie}});
const write=(url:string,payload:object,key:string=randomUUID(),method:'POST'|'PUT'='POST')=>app.app.inject({method,url:'/api'+url,payload,headers:{origin,cookie:front.cookie,'x-csrf-token':front.csrf,'idempotency-key':key}});
async function inbox(){
 const number='SYNTHDOC'+randomUUID().replaceAll('-','').slice(0,10).toUpperCase(),{form}=syntheticApprovalForm([{name:'合成审批待核',gender:'',document:number,phone:''}]);form.instanceId=randomUUID();forms.set(form.instanceId,form);
 const accepted=await acceptApprovalEvent(app.runtime,{scopeId,eventId:randomUUID(),messageId:randomUUID(),instanceId:form.instanceId,templateId:form.templateId,action:'AGREE',occurredAt:new Date().toISOString(),raw:{synthetic:true}});await processApprovalInbox(app.runtime,accepted.inboxId);
 return {id:accepted.inboxId,number};
}
describe('IDC-04 APR-03 APR-04 M9 known identity text API projection',()=>{
 it('old normalized referrer and row text use one safe projection without rewriting protected evidence',async()=>{
  const f=await inbox();let revisionId='';
  await app.runtime.db.transaction().execute(async db=>{const row=await db.selectFrom('approval_inbox').selectAll().where('id','=',f.id).forUpdate().executeTakeFirstOrThrow(),payload=await loadApprovalPayload(db,app.runtime,row,row.normalized_revision_id!);payload.referrer='旧推荐人 '+f.number;payload.rows[0]!.name='旧姓名 '+f.number;
   revisionId=await saveApprovalRevision(db,app.runtime,row,'NORMALIZED',payload,{normalized:payload,mappingVersion:row.mapping_version});await db.updateTable('approval_inbox').set({normalized_revision_id:revisionId}).where('id','=',row.id).execute();});
  const before=await app.runtime.db.selectFrom('approval_payload_revision').selectAll().where('id','=',revisionId).executeTakeFirstOrThrow();
  const response=await read('/approvals/'+f.id);expect(response.statusCode,response.body).toBe(200);const view=ApprovalResponseSchema.parse(response.json()).approval;expect(view.parsed?.referrer).toBeNull();expect(view.rows[0]!.name).toBe('');expect(response.body).not.toContain(f.number);
  expect(await app.runtime.db.selectFrom('approval_payload_revision').selectAll().where('id','=',revisionId).executeTakeFirstOrThrow()).toEqual(before);
 });
 it('correction CLEAR still protects the old document in name and referrer through reads and same-key receipts',async()=>{
  const f=await inbox(),response=await read('/approvals/'+f.id),approval=ApprovalResponseSchema.parse(response.json()).approval;
  const made=await write(`/approvals/${f.id}/correction-drafts`,{draftId:randomUUID(),expectedInboxVersion:approval.version});expect(made.statusCode,made.body).toBe(201);const draft=ApprovalCorrectionResponseSchema.parse(made.json()).draft;
  const key=randomUUID(),body={expectedInboxVersion:draft.inboxVersion,expectedDraftVersion:draft.version,payload:{...draft.payload,referrer:'核对 '+f.number,rows:draft.payload.rows.map(row=>({rowId:row.rowId,name:'核对 '+f.number,gender:'MALE',phone:row.phone,document:{action:'CLEAR'}}))}},url='/approval-correction-drafts/'+draft.id;
  const result=await write(url,body,key,'PUT');expect(result.statusCode,result.body).toBe(200);const view=ApprovalCorrectionResponseSchema.parse(result.json());expect(view.canCreate).toBe(false);expect(view.issues).toEqual(expect.arrayContaining([expect.objectContaining({code:'APPROVAL_PERSONAL_TEXT_INVALID'})]));expect(result.body).not.toContain(f.number);
  expect((await write(url,body,key,'PUT')).json()).toEqual(result.json());expect((await read(url)).body).not.toContain(f.number);expect((await read('/approvals/operations/'+key)).body).not.toContain(f.number);
  const created=await write(`/approvals/${f.id}/create-reservation`,{expectedInboxVersion:draft.inboxVersion,draftId:draft.id,draftVersion:view.draft.version});expect(created.statusCode).toBe(409);expect((await app.runtime.db.selectFrom('approval_inbox').select('reservation_id').where('id','=',f.id).executeTakeFirstOrThrow()).reservation_id).toBeNull();
  expect(JSON.stringify(await app.runtime.db.selectFrom('audit_event').select('before_after').where('entity_id','=',draft.id).execute())).not.toContain(f.number);
 });
});
