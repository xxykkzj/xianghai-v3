import { IdSchema, personalText, NotificationBusinessReferenceSchema, type NotificationTopic } from '@hms/contracts';
import { renderNotificationTemplate, type NotificationTemplateVariables } from '@hms/domain';
import type { Selectable } from 'kysely';
import type { OutboxTable } from '@hms/db';
import type { Runtime } from './runtime.js';
export const DEFAULT_NOTIFICATION_TEMPLATES:Readonly<Record<NotificationTopic,string>>={
 CHECK_IN:'订单{{reservationReference}}已办理入住，请前台核对。{{internalLink}}',
 CLEANING:'房间{{roomNumber}}有清扫事项，请查看任务状态。{{internalLink}}',
 MAINTENANCE:'房间{{roomNumber}}有维修事项，请查看任务状态。{{internalLink}}',
 APPROVAL_ATTENTION:'审批{{reservationReference}}需要前台核对。{{internalLink}}',
 NO_SHOW:'订单{{reservationReference}}已执行未到检查，请核对待处理事项。{{internalLink}}',
 OVERDUE:'订单{{reservationReference}}已执行逾期检查，请核对实际住宿。{{internalLink}}',
 RULE_FAILURE:'订单{{reservationReference}}的{{ruleName}}处理失败，请前台核对。{{internalLink}}',
};
const referenceText=(value:unknown)=>{const parsed=NotificationBusinessReferenceSchema.safeParse(value);return parsed.success?parsed.data:null;};
const text=(value:unknown,max=100)=>{const parsed=personalText(max).safeParse(value);return parsed.success?parsed.data:null;};
export async function notificationFacts(runtime:Runtime,event:Selectable<OutboxTable>):Promise<{topic:NotificationTopic|null;reference:string|null;variables:NotificationTemplateVariables}>{
 const payload=event.payload&&typeof event.payload==='object'&&!Array.isArray(event.payload)?event.payload:{};
 let topic:NotificationTopic|null=null;let reference=referenceText(payload['reservationReference']);let roomNumber='请查看任务列表';let link=`/notifications/${event.id}`;
 const entity=IdSchema.safeParse(payload['entityId']);const entityId=entity.success?entity.data:null;
 if(['reservation.stays.checked_in','reservation.walk_in'].includes(event.topic))topic='CHECK_IN';
 else if(['reservation.stays.checked_out','reservation.stay.moved'].includes(event.topic))topic='CLEANING';
 else if(event.topic==='stay.rule.failed')topic='RULE_FAILURE';
 else if(event.topic==='stay.rule.no_show')topic='NO_SHOW';
 else if(event.topic==='stay.rule.overdue')topic='OVERDUE';
 else if(['approval.needs_action','approval.source.revoked','approval.attention'].includes(event.topic))topic='APPROVAL_ATTENTION';
 if(entityId&&payload['entityType']==='reservation'){const reservation=await runtime.db.selectFrom('reservation').select('reference').where('id','=',entityId).executeTakeFirst();if(reservation){reference=reservation.reference;link=`/reservations/${entityId}`;}}
 if(entityId&&payload['entityType']==='room_stay'){const stay=await runtime.db.selectFrom('room_stay as s').innerJoin('reservation as r','r.id','s.reservation_id').innerJoin('room','room.id','s.room_id').select(['r.id','r.reference','room.number']).where('s.id','=',entityId).executeTakeFirst();if(stay){reference=stay.reference;roomNumber=stay.number;link=`/reservations/${stay.id}`;}}
 if(event.topic.startsWith('task.')&&typeof payload['taskId']==='string'){
  const task=await runtime.db.selectFrom('task').innerJoin('room','room.id','task.room_id').select(['task.id','task.type','room.number']).where('task.id','=',payload['taskId']).executeTakeFirst();
  if(task&&['task.create','task.complete'].includes(event.topic)){topic=task.type==='CLEANING'?'CLEANING':task.type==='MAINTENANCE'?'MAINTENANCE':null;roomNumber=task.number;link=`/tasks/${task.id}`;}
 }
 if(topic==='APPROVAL_ATTENTION'){const approvalId=IdSchema.safeParse(payload['approvalId']??entityId);if(approvalId.success){link=`/approvals/${approvalId.data}`;reference=referenceText(payload['instanceReference'])??reference;}}
 const ruleName=payload['rule']==='OVERDUE'?'逾期处理':payload['rule']==='NO_SHOW'?'未到处理':text(payload['ruleName'])??'住宿规则';
 return {topic,reference,variables:{reservationReference:reference??'待核对',roomNumber,ruleName,status:'请核对当前处理状态',internalLink:link,maskedPhone:'[未登记]'}};
}
export function renderWorkNotification(text:string,variables:NotificationTemplateVariables):string{const rendered=renderNotificationTemplate(text,variables);if(rendered.length>2000)throw new Error('NOTIFICATION_TEMPLATE_INVALID');return rendered;}
