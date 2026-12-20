import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { sql } from 'kysely';
import { businessDateAt } from '@hms/domain';
import { StayOperationResponseSchema, TaskResponseSchema, type NotificationTopic } from '@hms/contracts';
import type { ProviderApprovalForm } from '@hms/contracts/server';
import { createWorkNotificationSimulator } from '@hms/simulators';
import { createDevelopmentApplication } from '../dev-application.js';
import { acceptApprovalEvent, processApprovalInbox } from '../approval-processing.js';
import { runStayRules } from '../stay-rules.js';
import { deliverOutbox } from '../outbox.js';
import { fixture, checkin } from './stay-test-fixtures.js';
import { syntheticApprovalForm, syntheticApprovalMapping } from '../../../../packages/domain/test/helpers/approval-form.js';

const origin='http://127.0.0.1:5173', scopeId=randomUUID(), corpId=randomUUID();
const provider=createWorkNotificationSimulator(), forms=new Map<string,ProviderApprovalForm>();
const recipientId=randomUUID(), recipientUser=`synthetic-topic-${randomUUID()}`;
let app:Awaited<ReturnType<typeof createDevelopmentApplication>>;
let cookie='',csrf='';
const write=(path:string,payload:object,method:'POST'|'PUT'='POST',key=randomUUID())=>app.app.inject({method,url:'/api'+path,payload,headers:{origin,cookie,'x-csrf-token':csrf,'idempotency-key':key}});
beforeAll(async()=>{
 app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin,secureCookies:false,developmentKey:'synthetic-notification-topics-session-key',outboxQueue:`topics-${randomUUID()}`,approvalQueue:`approvals-topics-${randomUUID()}`,
  personalData:integrationPersonalDataConfig(),
  notifications:{scopeId,corpId,agentId:'synthetic-topic-agent',provider},
  approvals:{scopeId,activeKeyVersion:'synthetic',encryptionKeys:{synthetic:Buffer.alloc(32,74)},fingerprintKey:Buffer.alloc(32,75),provider:{getInstance:async({instanceId})=>{const form=forms.get(instanceId);if(!form)throw new Error('SYNTHETIC_FORM_MISSING');return form;},listInstances:async()=>({instanceIds:[],nextCursor:null})}}});
 const logged=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId:'00000000-0000-4000-8000-000000000001'}});expect(logged.statusCode).toBe(201);cookie=logged.cookies.map(c=>`${c.name}=${c.value}`).join('; ');csrf=logged.json<{csrfToken:string}>().csrfToken;
 await app.runtime.db.insertInto('staff').values({id:recipientId,name:'合成通知主题前台',status:'ACTIVE'}).execute();
 await app.runtime.db.insertInto('staff_role').values({staff_id:recipientId,role:'FRONT_DESK'}).execute();
 await app.runtime.db.insertInto('dingtalk_identity').values({id:randomUUID(),corp_id:corpId,user_id:recipientUser,staff_id:recipientId}).execute();
 const settings=(await app.app.inject({url:'/api/notification-settings',headers:{cookie}})).json<{settings:{version:number}}>();expect((await write('/notification-settings',{expectedVersion:settings.settings.version,recipientStaffIds:[recipientId]},'PUT')).statusCode).toBe(200);
 const mapping=await write(`/approval-mappings/${randomUUID()}`,{expectedVersion:0,mapping:syntheticApprovalMapping},'PUT');expect(mapping.statusCode,mapping.body).toBe(200);
});
afterAll(async()=>{if(app){await app.runtime.db.deleteFrom('notification_settings').execute();await app.close();}});
async function eventForKey(key:string){return app.runtime.db.selectFrom('outbox').selectAll().where(sql<boolean>`payload->>'operationKey' = ${key}`).executeTakeFirstOrThrow();}
async function deliver(id:string,topic:NotificationTopic,link:string,reference:string|null,roomNumber?:string){
 const before=provider.submissions().length;
 await deliverOutbox(app.runtime,id);
 expect(await app.runtime.db.selectFrom('outbox').select('state').where('id','=',id).executeTakeFirstOrThrow()).toEqual({state:'PENDING'});
 expect(await app.runtime.db.selectFrom('notification_delivery').select(['topic','business_reference','recipient_staff_ids']).where('outbox_id','=',id).executeTakeFirstOrThrow()).toEqual({topic,business_reference:reference,recipient_staff_ids:[recipientId]});
 const sent=provider.submissions().at(-1)!;expect(provider.submissions()).toHaveLength(before+1);expect(sent.recipientUserIds).toEqual([recipientUser]);expect(sent.scopeId).toBe(scopeId);expect(sent.agentId).toBe('synthetic-topic-agent');expect(sent.text).toContain(link);if(roomNumber)expect(sent.text).toContain(roomNumber);
 for(const secret of ['合成操作客','合成通知审批客','19900000000','预订或住宿安排已更新','房间任务已更新'])expect(sent.text).not.toContain(secret);
 await deliverOutbox(app.runtime,id);expect(await app.runtime.db.selectFrom('outbox').select('state').where('id','=',id).executeTakeFirstOrThrow()).toEqual({state:'SENT'});
 await deliverOutbox(app.runtime,id);expect(provider.submissions()).toHaveLength(before+1);
}
it('NTF-01 NTF-03 STAY-01 STAY-02 HK-05 real check-in, checkout cleaning and maintenance API events reach the configured front desk',async()=>{
 const today=businessDateAt(new Date()),end=businessDateAt(new Date(Date.now()+2*86400000));const f=await fixture(false,'PERSON','NONE',`[${today},${end})`);
 const inKey=randomUUID();const entered=await write(`/reservations/${f.id}/stays/check-in`,{expectedVersion:1,selections:[{scope:'ROOM',stayId:f.stay,expectedStayVersion:1}],occurrence:{kind:'NOW'}},'POST',inKey);expect(entered.statusCode,entered.body).toBe(200);const state=StayOperationResponseSchema.parse(entered.json());const incoming=await eventForKey(inKey);expect(incoming.topic).toBe('reservation.stays.checked_in');await deliver(incoming.id,'CHECK_IN',`/reservations/${f.id}`,f.id);
 const outKey=randomUUID();const departed=await write(`/reservations/${f.id}/stays/check-out`,{expectedVersion:state.reservation.version,selections:[{scope:'ROOM',stayId:f.stay,expectedStayVersion:state.reservation.stays[0]!.version,capacityDisposition:'RELEASE',returnCardIds:[]}],occurrence:{kind:'NOW'}},'POST',outKey);expect(departed.statusCode,departed.body).toBe(200);expect(await app.runtime.db.selectFrom('task').select('id').where('room_id','=',f.room).where('type','=','CLEANING').execute()).toHaveLength(1);const cleaning=await eventForKey(outKey);expect(cleaning.topic).toBe('reservation.stays.checked_out');await deliver(cleaning.id,'CLEANING',`/reservations/${f.id}`,f.id);
 const room=await app.runtime.db.selectFrom('room').select(['version','number']).where('id','=',f.room).executeTakeFirstOrThrow(),repairKey=randomUUID();const repaired=await write('/tasks',{roomId:f.room,expectedRoomVersion:room.version,type:'MAINTENANCE',description:'合成房间检修',closure:null},'POST',repairKey);expect(repaired.statusCode,repaired.body).toBe(201);const repair=TaskResponseSchema.parse(repaired.json());const maintenance=await eventForKey(repairKey);expect(maintenance.topic).toBe('task.create');await deliver(maintenance.id,'MAINTENANCE',`/tasks/${repair.task.id}`,null,room.number);
});
it('NTF-01 NTF-03 STAY-07 STAY-08 real no-show and overdue rule producers send safe reservation links without changing notification-only occupancy',async()=>{
 await app.runtime.db.updateTable('stay_settings').set({no_show_enabled:true,no_show_local_time:'22:00',overdue_auto_checkout_enabled:false}).where('singleton','=',true).execute();
 const noShow=await fixture(),overdue=await fixture();await checkin(overdue);
 expect(await runStayRules(app.runtime,new Date('2099-06-01T14:00:00Z'),[noShow.id])).toMatchObject({failed:0,completed:1});
 expect(await runStayRules(app.runtime,new Date('2099-06-05T01:00:00Z'),[overdue.id])).toMatchObject({failed:0,completed:1});
 for(const [f,topic,raw] of [[noShow,'NO_SHOW','stay.rule.no_show'],[overdue,'OVERDUE','stay.rule.overdue']] as const){const events=await app.runtime.db.selectFrom('outbox').selectAll().where('topic','=',raw).where(sql<boolean>`payload->>'entityId' = ${f.stay}`).execute();expect(events).toHaveLength(f.occupants.length);for(const event of events)await deliver(event.id,topic,`/reservations/${f.id}`,f.id);}
 expect(await app.runtime.db.selectFrom('room_stay').select('status').where('id','=',overdue.stay).executeTakeFirstOrThrow()).toEqual({status:'IN_HOUSE'});
});
it('NTF-01 NTF-03 APR-04 a real invalid approval parsing pipeline durably notifies front desk without source personal data',async()=>{
 const {form}=syntheticApprovalForm([{name:'合成通知审批客',document:'',gender:'',phone:'19900000000'}]);form.instanceId=randomUUID();forms.set(form.instanceId,form);
 const accepted=await acceptApprovalEvent(app.runtime,{scopeId,eventId:randomUUID(),messageId:randomUUID(),instanceId:form.instanceId,templateId:form.templateId,action:'AGREE',occurredAt:new Date().toISOString(),raw:{synthetic:true}});await processApprovalInbox(app.runtime,accepted.inboxId);
 const inbox=await app.runtime.db.selectFrom('approval_inbox').select(['processing_state','reservation_id','issues']).where('id','=',accepted.inboxId).executeTakeFirstOrThrow();expect(inbox).toMatchObject({processing_state:'NEEDS_ACTION',reservation_id:null,issues:expect.arrayContaining([expect.objectContaining({code:'APPROVAL_GENDER_MISSING',originalRowNumber:1})])});
 const events=await app.runtime.db.selectFrom('outbox').selectAll().where('topic','=','approval.attention').where(sql<boolean>`payload->>'approvalId' = ${accepted.inboxId}`).execute();expect(events).toHaveLength(1);await deliver(events[0]!.id,'APPROVAL_ATTENTION',`/approvals/${accepted.inboxId}`,null);
});
