import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll,beforeAll,expect,inject,it } from 'vitest';
import { NotificationOperationReceiptSchema, NotificationSettingsResponseSchema } from '@hms/contracts';
import { createDevelopmentApplication } from '../dev-application.js';
import { createWorkNotificationSimulator } from '../../../../packages/simulators/src/work-notification.js';
import { deliverOutbox } from '../outbox.js';
const origin='http://127.0.0.1:5173';let app:Awaited<ReturnType<typeof createDevelopmentApplication>>;const provider=createWorkNotificationSimulator();
const admin='00000000-0000-4000-8000-000000000001',front='00000000-0000-4000-8000-000000000002',cleaner='00000000-0000-4000-8000-000000000003';
type Login={cookie:string;csrf:string};let adminLogin:Login;
async function login(id:string):Promise<Login>{const response=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId:id}});expect(response.statusCode).toBe(201);return {cookie:response.cookies.map(c=>`${c.name}=${c.value}`).join('; '),csrf:response.json<{csrfToken:string}>().csrfToken};}
async function write(path:string,payload:object,method:'PUT'|'POST'='PUT',key=randomUUID(),who=adminLogin){return app.app.inject({method,url:`/api/${path}`,headers:{origin,cookie:who.cookie,'x-csrf-token':who.csrf,'idempotency-key':key},payload});}
async function get(path:string,who=adminLogin){return app.app.inject({url:`/api/${path}`,headers:{cookie:who.cookie}});}
beforeAll(async()=>{app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin,secureCookies:false,developmentKey:'synthetic-notification-http-key-32-bytes',outboxQueue:`notify-http-${randomUUID()}`,notifications:{scopeId:'synthetic-http',corpId:'synthetic-http-corp',agentId:'synthetic-agent',provider}});adminLogin=await login(admin);await app.runtime.db.insertInto('dingtalk_identity').values({id:randomUUID(),corp_id:'synthetic-http-corp',user_id:'synthetic-notify-front',staff_id:front}).execute();});
afterAll(async()=>{if(app){await app.runtime.db.deleteFrom('notification_settings').execute();await app.runtime.db.deleteFrom('notification_template').execute();await app.close();}});
it('[NTF-01][IAM-02][OPS-01] only admins configure, recipients require actual FRONT_DESK, virtual defaults do not seed SQL',async()=>{
 expect(NotificationSettingsResponseSchema.parse((await get('notification-settings')).json())).toEqual({settings:{version:0,recipientStaffIds:[],invalidRecipientStaffIds:[]}});
 expect(await app.runtime.db.selectFrom('notification_settings').selectAll().execute()).toEqual([]);
 const frontLogin=await login(front),cleanerLogin=await login(cleaner);
 for(const who of [frontLogin,cleanerLogin])expect((await get('notifications',who)).statusCode).toBe(403);
 expect((await write('notification-settings',{expectedVersion:0,recipientStaffIds:[admin]})).statusCode).toBe(409);
 const saved=await write('notification-settings',{expectedVersion:0,recipientStaffIds:[front]});expect(saved.statusCode).toBe(200);expect(saved.json()).toEqual({settings:{version:1,recipientStaffIds:[front],invalidRecipientStaffIds:[]}});
 const audit=await app.runtime.db.selectFrom('audit_event').selectAll().where('action','=','notification.settings').where('request_id','=',String(saved.headers['x-request-id'])).executeTakeFirstOrThrow();expect(audit).toMatchObject({actor_id:admin,entity_type:'notification_settings',entity_id:'singleton',before_after:{before:{settings:{version:0,recipientStaffIds:[]}},after:{settings:{version:1,recipientStaffIds:[front]}}}});
});
it('NTF-02 keeps old deliveries readable without exposing retired topics',async()=>{
 const id=randomUUID();
 await app.runtime.db.insertInto('outbox').values({id,topic:'synthetic.retired',payload:{},state:'SKIPPED',completed_at:new Date()}).execute();
 await sql`insert into notification_delivery(outbox_id,topic,phase) values(${id},'OVERDUE','COMPLETE')`.execute(app.runtime.db);
 const detail=await get('notifications/'+id);
 expect(detail.statusCode).toBe(200);
 expect(detail.json()).toMatchObject({notification:{id,topic:null,state:'SKIPPED'}});
});
it('[NTF-02][NTF-03][OPS-01] template CAS and lost response use safe same-key receipt; preview uses synthetic values without send',async()=>{
 const key=randomUUID(),input={expectedVersion:0,enabled:true,text:'订单{{reservationReference}}：{{status}}'};
 const first=await write('notification-templates/CHECK_IN',input,'PUT',key);expect(first.statusCode).toBe(200);
 const replay=await write('notification-templates/CHECK_IN',input,'PUT',key);expect(replay.json()).toEqual(first.json());
 const receipt=NotificationOperationReceiptSchema.parse((await get(`notifications/operations/${key}`)).json());expect(receipt.state).toBe('COMPLETED');
 const audits=await app.runtime.db.selectFrom('audit_event').selectAll().where('action','=','notification.template').where('entity_id','=','CHECK_IN').where('request_id','in',[String(first.headers['x-request-id']),String(replay.headers['x-request-id'])]).execute();expect(audits).toHaveLength(1);expect(audits[0]).toMatchObject({actor_id:admin,entity_type:'notification_template',before_after:{before:{template:{version:0}},after:{template:{version:1,text:input.text}}}});
 expect((await write('notification-templates/CHECK_IN',{...input,text:'已改变'})).statusCode).toBe(409);
 const before=provider.submissions().length;const preview=await write('notification-templates/CHECK_IN/preview',{text:input.text},'POST');expect(preview.statusCode).toBe(200);expect(preview.body).toContain('SYNTH-0001');expect(provider.submissions()).toHaveLength(before);
 expect((await write('notification-templates/CHECK_IN/preview',{text:'{{document}}'},'POST')).statusCode).toBe(400);
});
it('[NTF-02][OPS-04] UNKNOWN normal retry is forbidden with a safe replayable error receipt and no second send',async()=>{
 const id=randomUUID();await app.runtime.db.insertInto('outbox').values({id,topic:'reservation.stays.checked_in',payload:{reservationReference:'SYNTH-UNKNOWN'},last_error:null,completed_at:null}).execute();provider.queueSend('THROW');await deliverOutbox(app.runtime,id);const detail=(await get(`notifications/${id}`)).json<{notification:{state:string;version:number}}>();expect(detail.notification.state).toBe('UNKNOWN');
 const key=randomUUID(),before=provider.submissions().length,response=await write(`notifications/${id}/retry`,{expectedVersion:detail.notification.version},'POST',key);expect(response.statusCode).toBe(409);expect(response.json()).toMatchObject({code:'NOTIFICATION_RETRY_FORBIDDEN'});expect(provider.submissions()).toHaveLength(before);expect(NotificationOperationReceiptSchema.parse((await get(`notifications/operations/${key}`)).json()).state).toBe('COMPLETED');
});

it('[NTF-02] state filtering precedes pagination and rejects unknown notification states',async()=>{
 const id=randomUUID();await app.runtime.db.insertInto('notification_settings').values({recipient_staff_ids:[front]}).onConflict(oc=>oc.column('singleton').doUpdateSet({recipient_staff_ids:[front]})).execute();
 for(const eventId of [id,randomUUID()]){await app.runtime.db.insertInto('outbox').values({id:eventId,topic:'reservation.stays.checked_in',payload:{reservationReference:'SYNTH-FILTER'},last_error:null,completed_at:null}).execute();provider.queueSend('THROW');await deliverOutbox(app.runtime,eventId);}
 const result=await get('notifications?limit=100&state=UNKNOWN');expect(result.statusCode).toBe(200);const body=result.json<{notifications:{id:string;state:string}[];nextCursor:string|null}>();expect(body.notifications.some(row=>row.id===id)).toBe(true);expect(body.notifications.every(row=>row.state==='UNKNOWN')).toBe(true);
 const page=(await get('notifications?limit=1&state=UNKNOWN')).json<typeof body>();expect(page.notifications).toHaveLength(1);expect(page.nextCursor).not.toBeNull();const next=(await get(`notifications?limit=100&state=UNKNOWN&cursor=${page.nextCursor}`)).json<typeof body>();expect(next.notifications.every(row=>row.id!==page.notifications[0]?.id&&row.state==='UNKNOWN')).toBe(true);expect(next.notifications.some(row=>row.id===id)||page.notifications.some(row=>row.id===id)).toBe(true);
 expect((await get('notifications?state=DELIVERED')).statusCode).toBe(400);
});

it('[NTF-02][OPS-01] explicit failed retry returns 200 and audits the same outbox before and after once',async()=>{
 const id=randomUUID();await app.runtime.db.insertInto('outbox').values({id,topic:'reservation.stays.checked_in',payload:{reservationReference:'SYNTH-RETRY'},last_error:null,completed_at:null}).execute();provider.queueSend({state:'REJECTED',safeCode:'SYNTHETIC_REJECTED',retryable:false});await deliverOutbox(app.runtime,id);
 const before=(await get(`notifications/${id}`)).json<{notification:{state:string;version:number}}>();expect(before.notification.state).toBe('FAILED');const key=randomUUID(),input={expectedVersion:before.notification.version};
 const result=await write(`notifications/${id}/retry`,input,'POST',key);expect(result.statusCode).toBe(200);expect(result.json()).toMatchObject({notification:{id,state:'PENDING'}});expect((await write(`notifications/${id}/retry`,input,'POST',key)).json()).toEqual(result.json());
 const audits=await app.runtime.db.selectFrom('audit_event').selectAll().where('action','=','notification.retry').where('entity_id','=',id).execute();expect(audits).toHaveLength(1);expect(audits[0]).toMatchObject({actor_id:admin,entity_type:'outbox',before_after:{before:{notification:{id,state:'FAILED'}},after:{notification:{id,state:'PENDING'}}}});
});
