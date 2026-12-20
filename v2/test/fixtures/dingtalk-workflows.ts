import { randomUUID } from 'node:crypto';
import { SessionResponseSchema } from '@hms/contracts';
import type { ProviderApprovalEvent } from '@hms/contracts/server';
import { createApprovalSimulator, createWorkNotificationSimulator } from '../../packages/simulators/src/index.js';
import { syntheticApprovalForm, syntheticApprovalMapping } from '../../packages/domain/test/helpers/approval-form.js';
import { acceptApprovalEvent, processApprovalInbox } from '../../apps/api/src/approval-processing.js';
import { deliverOutbox } from '../../apps/api/src/outbox.js';
import type { createDevelopmentApplication } from '../../apps/api/src/dev-application.js';

export const e2eApprovalScope='synthetic-e2e-approvals';
const origin='http://127.0.0.1:5173', admin='00000000-0000-4000-8000-000000000001',front='00000000-0000-4000-8000-000000000002';
type App=Awaited<ReturnType<typeof createDevelopmentApplication>>;
export async function prepareDingTalkFixtures(app:App, approvals:ReturnType<typeof createApprovalSimulator>, notifications:ReturnType<typeof createWorkNotificationSimulator>) {
 const marker=await app.runtime.db.selectFrom('environment_marker').select('purpose').executeTakeFirstOrThrow();
 if(marker.purpose!=='TEST')throw new Error('M6_E2E_TEST_DATABASE_REQUIRED');
 const logged=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId:admin}});
 if(logged.statusCode!==201)throw new Error('M6_E2E_LOGIN_FAILED');
 const cookie=logged.cookies.map(item=>item.name+'='+item.value).join('; '),csrf=SessionResponseSchema.parse(logged.json()).csrfToken;
 async function write(url:string,payload:object,method:'POST'|'PUT'='PUT') {
  const result=await app.app.inject({method,url,headers:{origin,cookie,'x-csrf-token':csrf,'idempotency-key':randomUUID()},payload});
  if(result.statusCode<200||result.statusCode>=300)throw new Error('M6_E2E_SETUP_FAILED:'+url+':'+result.statusCode);
 }
 await write('/api/approval-mappings/'+randomUUID(),{expectedVersion:0,mapping:syntheticApprovalMapping});
 // Synthetic inventory facts, not precomputed outcomes: exactly two available one-bed guest rooms for this date.
 const rooms=await app.runtime.db.selectFrom('room').select(['id','number']).where('kind','=','GUEST').where('archived_at','is',null).execute();
 for(const room of rooms.filter(room=>!['A101','A102'].includes(room.number))) {
  await app.runtime.db.insertInto('room_closure').values({id:randomUUID(),room_id:room.id,during:'[2099-11-01,2099-11-03)',type:'OTHER',reason:'合成六人两房浏览器验收',created_by:admin,cancelled_at:null,cancelled_by:null,cancel_reason:null}).execute();
 }
 await app.runtime.db.insertInto('audit_event').values({actor_id:admin,action:'SYNTHETIC_M6_E2E_INVENTORY',entity_type:'environment',entity_id:'TEST',before_after:{availableRooms:2,availableBeds:2,during:'[2099-11-01,2099-11-03)'},request_id:randomUUID()}).execute();
 for(const browser of ['chromium','msedge']) {
  for(const kind of ['missing-gender','shortage','blacklist','duplicate','revoked','duplicate-identity']) {
   const instanceId='synthetic-e2e-'+browser+'-'+kind, count=kind==='shortage'?6:3;
   const rows=Array.from({length:count},(_,i)=>({name:'合成'+browser+kind+'访客'+(i+1),document:kind==='duplicate-identity'&&i<2?['999999','20000101','001','1'].join(''):'',gender:kind==='missing-gender'&&i===1?'':'男',phone:''}));
   const {form}=syntheticApprovalForm(rows);form.instanceId=instanceId;
   form.corpId='hms-synthetic-corp';
   form.approvalLink='https://aflow.dingtalk.com/dingtalk/mobile/homepage.htm?corpid=hms-synthetic-corp&procInstId='+instanceId+'#approval';
   for(const field of form.fields) {
    if(field.key==='start')field.value=kind==='shortage'?'2099-11-01':'2099-12-01';
    if(field.key==='end')field.value=kind==='shortage'?'2099-11-02':'2099-12-02';
   }
   if(kind==='blacklist')await app.runtime.db.insertInto('blacklist_entry').values({id:randomUUID(),name:rows[2]!.name,number_hmac:null,reason:'合成浏览器第三行核对'}).execute();
   approvals.register(e2eApprovalScope,form);
   const event:ProviderApprovalEvent={scopeId:e2eApprovalScope,eventId:randomUUID(),messageId:randomUUID(),instanceId,templateId:form.templateId,approvalLink:form.approvalLink,corpId:form.corpId,action:'AGREE',occurredAt:new Date().toISOString(),raw:{synthetic:true}};
   const accepted=await acceptApprovalEvent(app.runtime,event);
   if(kind==='duplicate')await Promise.all(Array.from({length:9},()=>acceptApprovalEvent(app.runtime,event)));
   await processApprovalInbox(app.runtime,accepted.inboxId);
   if(kind==='revoked')await acceptApprovalEvent(app.runtime,{...event,eventId:randomUUID(),messageId:randomUUID(),action:'REVOKE'});
   const inbox=await app.runtime.db.selectFrom('approval_inbox').selectAll().where('id','=',accepted.inboxId).executeTakeFirstOrThrow();
   if(['missing-gender','duplicate-identity'].includes(kind)?(inbox.processing_state!=='NEEDS_ACTION'||inbox.reservation_id!==null):inbox.reservation_id===null)throw new Error('M6_E2E_APPROVAL_STATE_FAILED:'+kind);
   if(kind==='shortage'&&!JSON.stringify(inbox.issues).includes('ROOM_SHORTAGE'))throw new Error('M6_E2E_SHORTAGE_NOT_REPRODUCED');
  }
 }
 // Independent templates let each browser prove a mapping correction through the real parser.
 for(const browser of ['chromium','msedge']) {
  for(const kind of ['range-config','range-no-duration']) {
   const instanceId='synthetic-e2e-'+browser+'-'+kind,templateId='synthetic-template-'+browser+'-'+kind;
   await write('/api/approval-mappings/'+randomUUID(),{expectedVersion:0,mapping:{...syntheticApprovalMapping,templateId,fields:kind==='range-config'?syntheticApprovalMapping.fields:{dateRange:{key:'synthetic-stay-range'},table:syntheticApprovalMapping.fields.table}}});
   const {form}=syntheticApprovalForm([{name:'合成'+browser+kind+'访客',document:'',gender:'男',phone:''}]);
   form.instanceId=instanceId;
   form.templateId=templateId;
   form.submittedAt='2020-01-01T00:00:00Z';
   form.corpId='hms-synthetic-corp';
   form.fields=[{key:'synthetic-stay-range',label:'合成入住日期区间',componentType:'DDDateRangeField',value:kind==='range-no-duration'?['2099-12-01','2099-12-02']:['2099-12-01','2099-12-02','2']},...form.fields.filter(field=>field.key==='people')];
   approvals.register(e2eApprovalScope,form);
   const accepted=await acceptApprovalEvent(app.runtime,{scopeId:e2eApprovalScope,eventId:randomUUID(),messageId:randomUUID(),instanceId,templateId,corpId:form.corpId,action:'AGREE',occurredAt:new Date().toISOString(),raw:{synthetic:true}});
   await processApprovalInbox(app.runtime,accepted.inboxId);
   const inbox=await app.runtime.db.selectFrom('approval_inbox').select(['processing_state','reservation_id','issues']).where('id','=',accepted.inboxId).executeTakeFirstOrThrow();
   if(kind==='range-config'?(inbox.processing_state!=='NEEDS_ACTION'||inbox.reservation_id!==null):inbox.reservation_id===null)throw new Error('M6_E2E_DATE_RANGE_STATE_FAILED:'+kind);
   if(kind==='range-no-duration'&&!JSON.stringify(inbox.issues).includes('DURATION_MISSING'))throw new Error('M6_E2E_DATE_RANGE_WARNING_MISSING');
  }
 }
 for(const browser of ['chromium','msedge']) {
  for(const kind of ['unknown','disabled'] as const) {
   const instanceId='synthetic-e2e-'+browser+'-template-'+kind,templateId='synthetic-template-filter-'+browser+'-'+kind;
   const month=browser==='chromium'?(kind==='unknown'?'01':'02'):(kind==='unknown'?'07':'08');
   const fields={dateRange:{key:'synthetic-r2-stay-range'},table:{key:'people'}};
   if(kind==='disabled')await write('/api/approval-mappings/'+randomUUID(),{expectedVersion:0,mapping:{...syntheticApprovalMapping,templateId,enabled:false,fields}});
   const {form}=syntheticApprovalForm([{name:'合成'+browser+kind+'待配置访客',document:'',gender:'男',phone:''}]);
   form.instanceId=instanceId;
   form.templateId=templateId;
   form.submittedAt='2021-'+month+'-15T12:00:00Z';
   form.corpId='hms-synthetic-corp';
   form.submitter={userId:'synthetic-r2-'+browser+'-'+kind,name:'合成未启用模板申请人'+browser+kind};
   form.fields=[{key:'synthetic-r2-stay-range',label:'合成入住日期区间',componentType:'DDDateRangeField',value:['2099-12-10','2099-12-11','2']},...form.fields.filter(field=>field.key==='people')];
   form.raw={synthetic:true,privateText:'synthetic-r2-private-form-'+browser+'-'+kind};
   approvals.register(e2eApprovalScope,form);
   const accepted=await acceptApprovalEvent(app.runtime,{scopeId:e2eApprovalScope,eventId:randomUUID(),messageId:randomUUID(),instanceId,templateId,corpId:form.corpId,action:'AGREE',occurredAt:form.submittedAt,raw:{synthetic:true,title:'synthetic-r2-private-title-'+browser+'-'+kind,submitterName:form.submitter.name}});
   await processApprovalInbox(app.runtime,accepted.inboxId);
   const inbox=await app.runtime.db.selectFrom('approval_inbox').select('reservation_id').where('id','=',accepted.inboxId).executeTakeFirstOrThrow();
   if(inbox.reservation_id!==null)throw new Error('M6_E2E_TEMPLATE_FILTER_CREATED_WITHOUT_ENABLED_MAPPING');
  }
 }
 await write('/api/dev/dingtalk/code',{staffId:front,flow:'H5_SILENT'},'POST');
 await write('/api/notification-settings',{expectedVersion:0,recipientStaffIds:[front]});
 for(const browser of ['chromium','msedge']) {
  for(const state of ['PENDING','SENT','FAILED','UNKNOWN','SKIPPED'] as const) {
   const id=randomUUID(),reference='synthetic-e2e-'+browser+'-'+state.toLowerCase();
   await app.runtime.db.insertInto('outbox').values({id,topic:state==='SKIPPED'?'synthetic.e2e.unhandled':'reservation.stays.checked_in',payload:{reservationReference:reference}}).execute();
   if(state==='UNKNOWN')notifications.queueSend('THROW');
   if(state==='FAILED')notifications.queueSend({state:'REJECTED',safeCode:'SYNTHETIC_TEMPORARY_FAILURE',retryable:true});
   await deliverOutbox(app.runtime,id);
   if(state==='SENT')await deliverOutbox(app.runtime,id);
   const actual=await app.runtime.db.selectFrom('outbox').select('state').where('id','=',id).executeTakeFirstOrThrow();
   if(actual.state!==state)throw new Error('M6_E2E_NOTIFICATION_STATE_FAILED:'+state+':'+actual.state);
  }
 }
}
