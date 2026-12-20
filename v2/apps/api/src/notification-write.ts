import { sql, type Transaction } from 'kysely';
import { fromKysely } from 'pg-boss';
import type { FastifyRequest } from 'fastify';
import { capabilitiesForRoles, createApiError, NotificationOperationReceiptSchema, type SaveNotificationSettings, type SaveNotificationTemplate, type NotificationTopic } from '@hms/contracts';
import { redactSensitive, SYNTHETIC_NOTIFICATION_VARIABLES } from '@hms/domain';
import type { Database } from '@hms/db';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { authenticate } from './authentication.js';
import { idempotent, type Outcome } from './mutations.js';
import { asJson, requireVersion } from './inventory-common.js';
import { eligibleNotificationTargets } from './notification-dispatch.js';
import { renderWorkNotification } from './notification-render.js';
import { notificationResponse, notificationSettings, notificationTemplates } from './notification-read.js';
export async function retryNotification(runtime:Runtime,db:Transaction<Database>,id:string,expectedVersion:number){
 await sql`select pg_advisory_xact_lock(hashtextextended(${id},1))`.execute(db);
 const event=await db.selectFrom('outbox').selectAll().where('id','=',id).forUpdate().executeTakeFirst();if(!event)throw new ApiFailure(404,'NOT_FOUND');requireVersion(event.version,expectedVersion);
 if(event.state!=='FAILED')throw new ApiFailure(409,'NOTIFICATION_RETRY_FORBIDDEN');
 const delivery=await db.selectFrom('notification_delivery').selectAll().where('outbox_id','=',id).forUpdate().executeTakeFirst();
 if(delivery?.frozen_at){
  const failures=await db.selectFrom('notification_recipient').select('staff_id').where('outbox_id','=',id).where('outcome','=','FAILED').execute();
  if(!failures.length)throw new ApiFailure(409,'NOTIFICATION_RETRY_FORBIDDEN');
  await db.updateTable('notification_recipient').set({outcome:'UNSENT',task_id:null,read:null,safe_code:null,updated_at:new Date()}).where('outbox_id','=',id).where('outcome','=','FAILED').execute();
  await db.updateTable('notification_delivery').set({phase:'READY',task_id:null,updated_at:new Date()}).where('outbox_id','=',id).execute();
 }
 await db.updateTable('outbox').set({state:'PENDING',last_error:null,version:event.version+1,updated_at:new Date(),completed_at:null,next_attempt_at:null}).where('id','=',id).execute();
 if(!await runtime.boss.send(runtime.outboxQueue,{eventId:id},{db:fromKysely(db)}))throw new Error('OUTBOX_ENQUEUE_FAILED');
 return notificationResponse(db,id);
}
export async function saveNotificationSettings(runtime:Runtime,db:Transaction<Database>,actor:string,input:SaveNotificationSettings){
 await sql`select pg_advisory_xact_lock(hashtextextended('notification.settings',1))`.execute(db);
 const current=await db.selectFrom('notification_settings').selectAll().where('singleton','=',true).forUpdate().executeTakeFirst();requireVersion(current?.version??0,input.expectedVersion);
 if(input.recipientStaffIds.length){
  if(!runtime.notifications)throw new ApiFailure(409,'NOTIFICATION_RECIPIENTS_REQUIRED');
  const targets=await eligibleNotificationTargets(db,input.recipientStaffIds,runtime.notifications.corpId);if(targets.length!==input.recipientStaffIds.length)throw new ApiFailure(409,'NOTIFICATION_RECIPIENTS_REQUIRED');
 }
 if(current)await db.updateTable('notification_settings').set({version:current.version+1,recipient_staff_ids:input.recipientStaffIds,updated_by:actor,updated_at:new Date()}).where('singleton','=',true).execute();
 else await db.insertInto('notification_settings').values({recipient_staff_ids:input.recipientStaffIds,updated_by:actor}).execute();
 return notificationSettings(db,runtime.notifications?.corpId);
}
export async function saveNotificationTemplate(db:Transaction<Database>,actor:string,topic:NotificationTopic,input:SaveNotificationTemplate){
 try{renderWorkNotification(input.text,SYNTHETIC_NOTIFICATION_VARIABLES);}catch{throw new ApiFailure(400,'NOTIFICATION_TEMPLATE_INVALID');}
 await sql`select pg_advisory_xact_lock(hashtextextended(${`notification.template:${topic}`},1))`.execute(db);
 const current=await db.selectFrom('notification_template').selectAll().where('topic','=',topic).forUpdate().executeTakeFirst();requireVersion(current?.version??0,input.expectedVersion);
 if(current)await db.updateTable('notification_template').set({version:current.version+1,enabled:input.enabled,text:input.text,updated_by:actor,updated_at:new Date()}).where('topic','=',topic).execute();
 else await db.insertInto('notification_template').values({topic,enabled:input.enabled,text:input.text,updated_by:actor}).execute();
 return {template:(await notificationTemplates(db)).templates.find(row=>row.topic===topic)!};
}
async function notificationAuditBefore(db:Transaction<Database>,operation:string,corpId?:string){
 const [action,id]=operation.split(':');
 if(action==='notification.retry'&&id)return {entity_type:'outbox',entity_id:id,before:await notificationResponse(db,id)};
 if(action==='notification.settings')return {entity_type:'notification_settings',entity_id:'singleton',before:await notificationSettings(db,corpId)};
 if(action==='notification.template'&&id){const template=(await notificationTemplates(db)).templates.find(row=>row.topic===id);if(template)return {entity_type:'notification_template',entity_id:id,before:{template}};}
 throw new Error('NOTIFICATION_AUDIT_OPERATION_INVALID');
}
export async function notificationWrite(runtime:Runtime,request:FastifyRequest,operation:string,input:unknown,perform:(db:Transaction<Database>,actor:string)=>Promise<unknown>):Promise<Outcome>{
 const initial=request.actor;const key=request.headers['idempotency-key'];if(!initial)throw new ApiFailure(401,'AUTH_REQUIRED');if(typeof key!=='string'||!/^[0-9a-f-]{36}$/i.test(key))throw new ApiFailure(400,'IDEMPOTENCY_REQUIRED');
 return runtime.db.transaction().execute(async db=>{
  await db.selectFrom('staff').select('id').where('id','=',initial.id).forShare().execute();const actor=await authenticate(db,request);if(!capabilitiesForRoles(actor.roles).includes('notifications.manage'))throw new ApiFailure(403,'FORBIDDEN');
  await sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([actor.id,'notification',key])},0))`.execute(db);
  const previous=await db.selectFrom('idempotency').select('operation').where('actor_id','=',actor.id).where('key','=',key).where('operation','like','notification.%').executeTakeFirst();if(previous&&previous.operation!==operation)throw new ApiFailure(409,'IDEMPOTENCY_CONFLICT');
  return idempotent(db,actor.id,operation,key,input,async()=>{
   await sql`savepoint notification_write`.execute(db);
   try{
    const audit=await notificationAuditBefore(db,operation,runtime.notifications?.corpId);const body=asJson(await perform(db,actor.id));NotificationOperationReceiptSchema.parse({state:'COMPLETED',status:200,body});
    await db.insertInto('audit_event').values({actor_id:actor.id,action:operation.split(':')[0]!,entity_type:audit.entity_type,entity_id:audit.entity_id,before_after:asJson(redactSensitive({before:audit.before,after:body})),request_id:request.id}).execute();
    await sql`set constraints all immediate`.execute(db);await sql`release savepoint notification_write`.execute(db);return {status:200,body};
   }catch(error){if(!(error instanceof ApiFailure))throw error;await sql`rollback to savepoint notification_write`.execute(db);await sql`release savepoint notification_write`.execute(db);return {status:error.status,body:asJson(createApiError(error.code,request.id))};}
  });
 });
}
export async function notificationReceipt(runtime:Runtime,request:FastifyRequest,key:string){
 if(!request.actor)throw new ApiFailure(401,'AUTH_REQUIRED');const actorId=request.actor.id;
 return runtime.db.transaction().execute(async db=>{
  await db.selectFrom('staff').select('id').where('id','=',actorId).forShare().execute();const actor=await authenticate(db,request);if(!capabilitiesForRoles(actor.roles).includes('notifications.manage'))throw new ApiFailure(403,'FORBIDDEN');
  await sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([actor.id,'notification',key])},0))`.execute(db);
  const row=await db.selectFrom('idempotency').selectAll().where('actor_id','=',actor.id).where('key','=',key).where('operation','like','notification.%').executeTakeFirst();
  return NotificationOperationReceiptSchema.parse(row?{state:'COMPLETED',status:row.status_code,body:row.response}:{state:'NOT_FOUND'});
 });
}
