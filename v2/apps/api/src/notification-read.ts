import { NOTIFICATION_TOPICS, NotificationSchema, NotificationSettingsResponseSchema, NotificationTemplateSchema, type Notification, type NotificationState } from '@hms/contracts';
import type { Transaction } from 'kysely';
import type { Database } from '@hms/db';
import type { Runtime } from './runtime.js';
import { DEFAULT_NOTIFICATION_TEMPLATES } from './notification-render.js';
import { eligibleNotificationTargets } from './notification-dispatch.js';
import { ApiFailure } from './errors.js';
type Db=Runtime['db']|Transaction<Database>;
export async function notificationResponse(db:Db,id:string):Promise<{notification:Notification}>{
 const outbox=await db.selectFrom('outbox').selectAll().where('id','=',id).executeTakeFirst();if(!outbox)throw new ApiFailure(404,'NOT_FOUND');
 const delivery=await db.selectFrom('notification_delivery').selectAll().where('outbox_id','=',id).executeTakeFirst();
 const recipients=await db.selectFrom('notification_recipient').select(['staff_id','outcome','safe_code','read']).where('outbox_id','=',id).orderBy('staff_id').execute();
 const count=(...outcomes:string[])=>recipients.filter(row=>outcomes.includes(row.outcome)).length;
 return {notification:NotificationSchema.parse({id,version:outbox.version,topic:delivery?.topic && NOTIFICATION_TOPICS.includes(delivery.topic) ? delivery.topic : null,state:outbox.state,phase:delivery?.phase??'UNPREPARED',businessReference:delivery?.business_reference??null,recipients:recipients.map(row=>({staffId:row.staff_id,outcome:row.outcome,safeCode:row.safe_code,read:row.read})),recipientCount:recipients.length,acceptedCount:count('ACCEPTED'),succeededCount:count('SUCCEEDED'),failedCount:count('FAILED','INVALID','FORBIDDEN'),unknownCount:count('UNKNOWN'),skippedCount:0,attemptCount:outbox.attempts,nextAttemptAt:outbox.next_attempt_at?.toISOString()??null,lastSafeErrorCode:outbox.last_error,createdAt:outbox.created_at.toISOString(),updatedAt:outbox.updated_at.toISOString()})};
}
export async function notificationPage(db:Db,input:{cursor?:string|undefined;limit?:number|undefined;state?:NotificationState|undefined}){
 let query=db.selectFrom('outbox').select('id');if(input.cursor)query=query.where('id','>',input.cursor);if(input.state)query=query.where('state','=',input.state);
 const limit=input.limit??50;const rows=await query.orderBy('id').limit(limit+1).execute();const page=rows.slice(0,limit);
 return {notifications:await Promise.all(page.map(async row=>(await notificationResponse(db,row.id)).notification)),nextCursor:rows.length>limit?page.at(-1)?.id??null:null};
}
export async function notificationSettings(db:Db,corpId?:string){
 const settings=await db.selectFrom('notification_settings').selectAll().where('singleton','=',true).executeTakeFirst();const ids=settings?.recipient_staff_ids??[];
 const eligible=new Set((corpId?await eligibleNotificationTargets(db,ids,corpId):[]).map(target=>target.staffId));
 return NotificationSettingsResponseSchema.parse({settings:{version:settings?.version??0,recipientStaffIds:ids,invalidRecipientStaffIds:ids.filter(id=>!eligible.has(id))}});
}
export async function notificationTemplates(db:Db){const rows=await db.selectFrom('notification_template').selectAll().execute();return {templates:NOTIFICATION_TOPICS.map(topic=>{const row=rows.find(candidate=>candidate.topic===topic);return NotificationTemplateSchema.parse({topic,version:row?.version??0,enabled:row?.enabled??true,text:row?.text??DEFAULT_NOTIFICATION_TEMPLATES[topic]});})};}
