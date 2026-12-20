import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { NotificationOperationReceiptSchema, NotificationResponseSchema, NotificationSettingsResponseSchema } from '@hms/contracts';
import { createDevelopmentApplication } from '../dev-application.js';
import { deliverOutbox } from '../outbox.js';
import { createWorkNotificationSimulator } from '../../../../packages/simulators/src/work-notification.js';

const origin='http://127.0.0.1:5173',corpId='synthetic-recipient-isolation';
const provider=createWorkNotificationSimulator();
let app:Awaited<ReturnType<typeof createDevelopmentApplication>>,cookie:string,csrf:string;
beforeAll(async()=>{
 app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin,secureCookies:false,developmentKey:'synthetic-recipient-isolation-key',outboxQueue:`recipient-isolation-${randomUUID()}`,notifications:{scopeId:'synthetic-isolation',corpId,agentId:'synthetic-agent',provider}});
 const response=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId:'00000000-0000-4000-8000-000000000001'}});
 expect(response.statusCode).toBe(201);cookie=response.cookies.map(c=>`${c.name}=${c.value}`).join('; ');csrf=response.json<{csrfToken:string}>().csrfToken;
});
afterAll(async()=>{if(app){await app.runtime.db.deleteFrom('notification_settings').execute();await app.close();}});
const get=(path:string)=>app.app.inject({url:`/api/${path}`,headers:{cookie}});
const write=(path:string,payload:object,method:'PUT'|'POST'='PUT',key=randomUUID())=>app.app.inject({method,url:`/api/${path}`,headers:{origin,cookie,'x-csrf-token':csrf,'idempotency-key':key},payload});
async function employee(bindingCorp=corpId){
 const id=randomUUID(),identity=randomUUID(),user=`synthetic-${randomUUID()}`;
 await app.runtime.db.insertInto('staff').values({id,name:'合成通知接收前台',status:'ACTIVE',dingtalk_user_id:null}).execute();
 await app.runtime.db.insertInto('staff_role').values({staff_id:id,role:'FRONT_DESK'}).execute();
 await app.runtime.db.insertInto('dingtalk_identity').values({id:identity,staff_id:id,corp_id:bindingCorp,user_id:user}).execute();return{id,identity,user};
}
async function settings(ids:string[]){await app.runtime.db.insertInto('notification_settings').values({recipient_staff_ids:ids}).onConflict(oc=>oc.column('singleton').doUpdateSet({recipient_staff_ids:ids})).execute();}
async function event(){const id=randomUUID();await app.runtime.db.insertInto('outbox').values({id,topic:'stay.rule.failed',payload:{reservationReference:'SYNTH-RECIPIENT-ISOLATION',ruleName:'未到处理'},last_error:null,completed_at:null}).execute();return id;}

it.each(['DISABLED','ROLE_REMOVED','OTHER_CORP'] as const)('[NTF-01][NTF-02][IAM-04] %s recipient is recorded while its healthy peer receives exactly once',async kind=>{
 const healthy=await employee(),invalid=await employee(kind==='OTHER_CORP'?'synthetic-previous-corp':corpId);
 await settings([healthy.id,invalid.id]);
 if(kind==='DISABLED')await app.runtime.db.updateTable('staff').set({status:'DISABLED'}).where('id','=',invalid.id).execute();
 if(kind==='ROLE_REMOVED')await app.runtime.db.deleteFrom('staff_role').where('staff_id','=',invalid.id).where('role','=','FRONT_DESK').execute();
 const id=await event(),before=provider.submissions().length;
 await deliverOutbox(app.runtime,id);
 expect(provider.submissions().slice(before).map(row=>row.recipientUserIds)).toEqual([[healthy.user]]);
 await deliverOutbox(app.runtime,id);
 const response=await get(`notifications/${id}`);expect(response.statusCode).toBe(200);
 const detail=NotificationResponseSchema.parse(response.json()).notification;
 expect(detail).toMatchObject({state:'FAILED',recipientCount:2,succeededCount:1,failedCount:1,unknownCount:0});
 expect(response.json()).toMatchObject({notification:{recipients:expect.arrayContaining([{staffId:healthy.id,outcome:'SUCCEEDED',safeCode:null,read:false},{staffId:invalid.id,outcome:kind==='OTHER_CORP'?'INVALID':'FORBIDDEN',safeCode:kind==='OTHER_CORP'?'RECIPIENT_IDENTITY_UNAVAILABLE':'RECIPIENT_NO_LONGER_ELIGIBLE',read:null}])}});
 expect(response.body).not.toContain(healthy.user);expect(response.body).not.toContain(invalid.identity);
 const rows=await app.runtime.db.selectFrom('notification_recipient').selectAll().where('outbox_id','=',id).execute();
 expect(rows.find(row=>row.staff_id===invalid.id)).toMatchObject({identity_id:kind==='OTHER_CORP'?null:invalid.identity,user_id:kind==='OTHER_CORP'?null:invalid.user});
 expect((await app.runtime.db.selectFrom('notification_delivery').select('recipient_staff_ids').where('outbox_id','=',id).executeTakeFirstOrThrow()).recipient_staff_ids).toEqual([healthy.id,invalid.id]);
 const current=await get('notification-settings');expect(current.json()).toMatchObject({settings:{recipientStaffIds:[healthy.id,invalid.id],invalidRecipientStaffIds:[invalid.id]}});
 const version=NotificationSettingsResponseSchema.parse(current.json()).settings.version;
 expect((await write('notification-settings',{expectedVersion:version,recipientStaffIds:[healthy.id,invalid.id]})).statusCode).toBe(409);
 expect((await write(`notifications/${id}/retry`,{expectedVersion:detail.version},'POST')).statusCode).toBe(409);
 await Promise.all([deliverOutbox(app.runtime,id),deliverOutbox(app.runtime,id)]);expect(provider.submissions()).toHaveLength(before+1);
 const saved=await write('notification-settings',{expectedVersion:version,recipientStaffIds:[healthy.id]});expect(saved.statusCode).toBe(200);expect(saved.json()).toMatchObject({settings:{recipientStaffIds:[healthy.id],invalidRecipientStaffIds:[]}});
});
it('[NTF-01][NTF-02] all invalid recipients remain visible with no send; empty configuration fails explicitly',async()=>{
 const invalid=await employee('synthetic-old-corp');await settings([invalid.id]);const id=await event(),before=provider.submissions().length;await deliverOutbox(app.runtime,id);
 expect((await get(`notifications/${id}`)).json()).toMatchObject({notification:{state:'FAILED',recipientCount:1,failedCount:1,recipients:[{staffId:invalid.id,outcome:'INVALID'}]}});
 await settings([]);const empty=await event();await deliverOutbox(app.runtime,empty);
 expect((await get(`notifications/${empty}`)).json()).toMatchObject({notification:{state:'FAILED',recipientCount:0,lastSafeErrorCode:'NOTIFICATION_RECIPIENTS_REQUIRED'}});expect(provider.submissions()).toHaveLength(before);
});
it('[NTF-01][OPS-04] historical settings receipts safely default the new invalid-recipient projection',()=>{
 expect(NotificationOperationReceiptSchema.parse({state:'COMPLETED',status:200,body:{settings:{version:1,recipientStaffIds:[]}}})).toMatchObject({body:{settings:{invalidRecipientStaffIds:[]}}});
});
