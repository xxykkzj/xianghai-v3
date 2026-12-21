import { IdSchema } from '@hms/contracts';
import { isDemoApproval } from './approval-common.js';
import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { ProviderDeliveryObservationSchema, ProviderNotificationSendResultSchema } from '@hms/contracts/server';
import type { Database, NotificationRecipientOutcome } from '@hms/db';
import type { Runtime } from './runtime.js';
import { notificationFacts, DEFAULT_NOTIFICATION_TEMPLATES, renderWorkNotification } from './notification-render.js';

type Db=Runtime['db']|Transaction<Database>;
const now=()=>new Date();
async function updateState(db:Db,id:string,state:'PENDING'|'SENT'|'FAILED'|'UNKNOWN'|'SKIPPED',code:string|null=null){await db.updateTable('outbox').set({state,last_error:code,version:sql<number>`version+1`,updated_at:now(),next_attempt_at:state==='PENDING'?new Date(Date.now()+1000):null,completed_at:['SENT','SKIPPED'].includes(state)?now():null}).where('id','=',id).execute();}
export async function eligibleNotificationTargets(db:Db,staffIds:readonly string[],corpId:string){
 if(!staffIds.length)return [];
 return db.selectFrom('staff').innerJoin('staff_role','staff_role.staff_id','staff.id').innerJoin('dingtalk_identity','dingtalk_identity.staff_id','staff.id').select(['staff.id as staffId','dingtalk_identity.id as identityId','dingtalk_identity.user_id as userId']).where('staff.id','in',[...staffIds]).where('staff.status','=','ACTIVE').where('staff_role.role','=','FRONT_DESK').where('dingtalk_identity.corp_id','=',corpId).orderBy('staff.id').execute();
}
async function prepare(runtime:Runtime,eventId:string){
 const event=await runtime.db.selectFrom('outbox').selectAll().where('id','=',eventId).executeTakeFirst();if(!event)return;
 const facts=await notificationFacts(runtime,event);
 await runtime.db.transaction().execute(async db=>{
  await db.insertInto('notification_delivery').values({outbox_id:eventId,topic:facts.topic,business_reference:facts.reference}).onConflict(oc=>oc.column('outbox_id').doNothing()).execute();
  const delivery=await db.selectFrom('notification_delivery').selectAll().where('outbox_id','=',eventId).forUpdate().executeTakeFirstOrThrow();if(delivery.frozen_at!==null)return;
  if(facts.topic===null){await db.updateTable('notification_delivery').set({phase:'COMPLETE'}).where('outbox_id','=',eventId).execute();await updateState(db,eventId,'SKIPPED','NOTIFICATION_TOPIC_SKIPPED');return;}
  const template=await db.selectFrom('notification_template').selectAll().where('topic','=',facts.topic).executeTakeFirst();
  if(template?.enabled===false){await db.updateTable('notification_delivery').set({phase:'COMPLETE',template_version:template.version}).where('outbox_id','=',eventId).execute();await updateState(db,eventId,'SKIPPED','NOTIFICATION_TEMPLATE_DISABLED');return;}
  const config=runtime.notifications;if(!config){await updateState(db,eventId,'FAILED','NOTIFICATION_NOT_CONFIGURED');return;}
  const settings=await db.selectFrom('notification_settings').selectAll().where('singleton','=',true).executeTakeFirst();const ids=settings?.recipient_staff_ids??[];
  const targets=await eligibleNotificationTargets(db,ids,config.corpId);
  if(!ids.length){await updateState(db,eventId,'FAILED','NOTIFICATION_RECIPIENTS_REQUIRED');return;}
  const eligible=new Set(targets.map(target=>target.staffId));
  const identities=await db.selectFrom('dingtalk_identity').select(['id','staff_id','user_id']).where('staff_id','in',ids).where('corp_id','=',config.corpId).execute();
  const identityByStaff=new Map(identities.map(identity=>[identity.staff_id,identity]));
  let rendered:string;try{rendered=renderWorkNotification(template?.text??DEFAULT_NOTIFICATION_TEMPLATES[facts.topic],facts.variables);}catch{await updateState(db,eventId,'FAILED','NOTIFICATION_TEMPLATE_INVALID');return;}
  await db.updateTable('notification_delivery').set({phase:'READY',scope_id:config.scopeId,agent_id:config.agentId,topic:facts.topic,business_reference:facts.reference,template_version:template?.version??0,rendered_text:rendered,recipient_staff_ids:ids,frozen_at:now(),updated_at:now()}).where('outbox_id','=',eventId).execute();
  await db.insertInto('notification_recipient').values(ids.map(staffId=>{
   const identity=identityByStaff.get(staffId),valid=eligible.has(staffId)&&identity!==undefined;
   return {outbox_id:eventId,staff_id:staffId,identity_id:identity?.id??null,user_id:identity?.user_id??null,outcome:valid?'UNSENT' as const:identity?'FORBIDDEN' as const:'INVALID' as const,safe_code:valid?null:identity?'RECIPIENT_NO_LONGER_ELIGIBLE':'RECIPIENT_IDENTITY_UNAVAILABLE'};
  })).execute();
 });
}
async function summarize(db:Db,eventId:string){
 const recipients=await db.selectFrom('notification_recipient').select(['outcome','safe_code']).where('outbox_id','=',eventId).execute();
 const has=(values:NotificationRecipientOutcome[])=>recipients.some(row=>values.includes(row.outcome));
 const state=has(['UNKNOWN'])?'UNKNOWN':has(['UNSENT','ACCEPTED'])?'PENDING':!recipients.length||has(['FAILED','INVALID','FORBIDDEN'])?'FAILED':'SENT';
 await updateState(db,eventId,state,state==='SENT'||state==='PENDING'?null:state==='UNKNOWN'?'NOTIFICATION_OUTCOME_UNKNOWN':'NOTIFICATION_RECIPIENT_FAILED');
 await db.updateTable('notification_delivery').set({phase:state==='PENDING'?'AWAITING_RESULT':'COMPLETE',updated_at:now()}).where('outbox_id','=',eventId).execute();
 if(state==='FAILED'&&has(['FAILED'])){
  const attempts=await db.selectFrom('notification_attempt').select(({fn})=>fn.countAll<string>().as('count')).where('outbox_id','=',eventId).where('phase','=','SUBMIT').executeTakeFirstOrThrow();
  if(Number(attempts.count)<5)await db.updateTable('outbox').set({next_attempt_at:new Date(Date.now()+30_000*Math.max(1,2**(Number(attempts.count)-1)))}).where('id','=',eventId).execute();
 }

}
/** Called under a session advisory lock. No database transaction spans provider I/O. */
export async function dispatchNotification(runtime:Runtime,eventId:string):Promise<void>{
 let event=await runtime.db.selectFrom('outbox').selectAll().where('id','=',eventId).executeTakeFirst();if(!event||['SENT','UNKNOWN','SKIPPED'].includes(event.state))return;
 // 旧发件箱可能已冻结收件人，手动重发也必须重新核对来源。
 if (event.topic.startsWith('approval.') && event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)) {
  const id = IdSchema.safeParse(event.payload['approvalId'] ?? event.payload['entityId']);
  if (id.success && await isDemoApproval(runtime.db, id.data)) {
   await updateState(runtime.db,eventId,'SKIPPED','NOTIFICATION_TOPIC_SKIPPED');
   return;
  }
 }
 if(event.state==='FAILED'){
  if(event.next_attempt_at===null||event.next_attempt_at.getTime()>Date.now())return;
  await runtime.db.transaction().execute(async db=>{
   const failures=await db.selectFrom('notification_recipient').select('staff_id').where('outbox_id','=',eventId).where('outcome','=','FAILED').execute();
   if(!failures.length){await db.updateTable('outbox').set({next_attempt_at:null}).where('id','=',eventId).execute();return;}
   await db.updateTable('notification_recipient').set({outcome:'UNSENT',task_id:null,read:null,safe_code:null,updated_at:now()}).where('outbox_id','=',eventId).where('outcome','=','FAILED').execute();
   await db.updateTable('notification_delivery').set({phase:'READY',task_id:null,updated_at:now()}).where('outbox_id','=',eventId).execute();await updateState(db,eventId,'PENDING');
  });
  event=await runtime.db.selectFrom('outbox').selectAll().where('id','=',eventId).executeTakeFirstOrThrow();if(event.state!=='PENDING')return;
 }

 let delivery=await runtime.db.selectFrom('notification_delivery').selectAll().where('outbox_id','=',eventId).executeTakeFirst();
 if(!delivery||delivery.frozen_at===null){await prepare(runtime,eventId);event=await runtime.db.selectFrom('outbox').selectAll().where('id','=',eventId).executeTakeFirstOrThrow();delivery=await runtime.db.selectFrom('notification_delivery').selectAll().where('outbox_id','=',eventId).executeTakeFirstOrThrow();if(event.state!=='PENDING')return;}
 if(delivery.phase==='SUBMITTING'){
  await runtime.db.transaction().execute(async db=>{await db.updateTable('notification_recipient').set({outcome:'UNKNOWN',safe_code:'SUBMIT_INTERRUPTED',updated_at:now()}).where('outbox_id','=',eventId).where('outcome','=','UNSENT').execute();await summarize(db,eventId);});return;
 }
 const config=runtime.notifications;if(!config||delivery.scope_id!==config.scopeId||delivery.agent_id!==config.agentId){await updateState(runtime.db,eventId,'FAILED','NOTIFICATION_CONFIG_CHANGED');return;}
 if(delivery.phase==='AWAITING_RESULT'){
  const accepted=await runtime.db.selectFrom('notification_recipient').selectAll().where('outbox_id','=',eventId).where('outcome','=','ACCEPTED').execute();
  for(const taskId of [...new Set(accepted.map(row=>row.task_id).filter((id):id is string=>id!==null))]){
   const targets=accepted.filter(row=>row.task_id===taskId);let observed;try{observed=ProviderDeliveryObservationSchema.parse(await config.provider.query({scopeId:delivery.scope_id!,agentId:delivery.agent_id!,taskId}));}catch{await runtime.db.transaction().execute(async db=>{await updateState(db,eventId,'PENDING','NOTIFICATION_QUERY_FAILED');await db.updateTable('outbox').set({next_attempt_at:new Date(Date.now()+30_000)}).where('id','=',eventId).execute();});continue;}
   await runtime.db.transaction().execute(async db=>{
    const current=await db.selectFrom('outbox').selectAll().where('id','=',eventId).forUpdate().executeTakeFirstOrThrow();
    const safeResults:object[]=[];
    for(const target of targets){
     const matches=observed.recipients.filter(row=>row.userId===target.user_id);const match=matches.length===1?matches[0]:undefined;
     const outcome=match?.outcome??(observed.complete?'UNKNOWN':'ACCEPTED');const safeCode=match?.safeCode??(observed.complete&&!match?'PROVIDER_RESULT_MISSING':null);
     await db.updateTable('notification_recipient').set({outcome,read:outcome==='SUCCEEDED'?match?.read??null:null,safe_code:safeCode,updated_at:now()}).where('outbox_id','=',eventId).where('staff_id','=',target.staff_id).where('outcome','!=','SUCCEEDED').execute();safeResults.push({staffId:target.staff_id,outcome,safeCode});
    }
    await db.insertInto('notification_attempt').values({id:randomUUID(),outbox_id:eventId,attempt_no:current.attempts+1,phase:'QUERY',recipient_staff_ids:targets.map(row=>row.staff_id),outcome:observed.complete?'COMPLETE':'PENDING',task_id:taskId,results:sql`${JSON.stringify(safeResults)}::jsonb`}).execute();await db.updateTable('outbox').set({attempts:current.attempts+1}).where('id','=',eventId).execute();await summarize(db,eventId);
   });
  }
  return;
 }
 if(delivery.phase!=='READY')return;
 const unsent=await runtime.db.selectFrom('notification_recipient').selectAll().where('outbox_id','=',eventId).where('outcome','=','UNSENT').execute();
 const eligible=await eligibleNotificationTargets(runtime.db,unsent.map(row=>row.staff_id),config.corpId);const allowed=unsent.filter((row):row is typeof row & {identity_id:string;user_id:string}=>row.identity_id!==null&&row.user_id!==null&&eligible.some(target=>target.staffId===row.staff_id&&target.identityId===row.identity_id&&target.userId===row.user_id));
 const allowedIds=new Set(allowed.map(row=>row.staff_id));const denied=unsent.filter(row=>!allowedIds.has(row.staff_id));
 const attemptNo=event.attempts+1;
 await runtime.db.transaction().execute(async db=>{
  if(denied.length)await db.updateTable('notification_recipient').set({outcome:'FORBIDDEN',safe_code:'RECIPIENT_NO_LONGER_ELIGIBLE',updated_at:now()}).where('outbox_id','=',eventId).where('staff_id','in',denied.map(row=>row.staff_id)).execute();
  if(!allowed.length){await summarize(db,eventId);return;}
  await db.updateTable('outbox').set({attempts:attemptNo,version:sql<number>`version+1`,updated_at:now()}).where('id','=',eventId).execute();
  await db.updateTable('notification_delivery').set({phase:'SUBMITTING',updated_at:now()}).where('outbox_id','=',eventId).execute();
 });
 if(!allowed.length)return;
 let result;try{result=ProviderNotificationSendResultSchema.parse(await config.provider.send({scopeId:delivery.scope_id!,agentId:delivery.agent_id!,recipientUserIds:allowed.map(row=>row.user_id),text:delivery.rendered_text!}));}catch{result={state:'UNKNOWN' as const,safeCode:'NOTIFICATION_SEND_UNKNOWN'};}
 await runtime.db.transaction().execute(async db=>{
  const outcome=result.state==='ACCEPTED'?'ACCEPTED':result.state==='REJECTED'?'FAILED':'UNKNOWN';const taskId=result.state==='ACCEPTED'?result.taskId:null;
  await db.updateTable('notification_recipient').set({outcome,task_id:taskId,safe_code:result.state==='ACCEPTED'?null:result.safeCode,updated_at:now()}).where('outbox_id','=',eventId).where('staff_id','in',allowed.map(row=>row.staff_id)).execute();
  await db.insertInto('notification_attempt').values({id:randomUUID(),outbox_id:eventId,attempt_no:attemptNo,phase:'SUBMIT',recipient_staff_ids:allowed.map(row=>row.staff_id),outcome:result.state,task_id:taskId,safe_code:result.state==='ACCEPTED'?null:result.safeCode}).execute();
  await db.updateTable('notification_delivery').set({phase:result.state==='ACCEPTED'?'AWAITING_RESULT':'COMPLETE',task_id:taskId,updated_at:now()}).where('outbox_id','=',eventId).execute();await summarize(db,eventId);
  if(result.state==='REJECTED'&&!result.retryable)await db.updateTable('outbox').set({next_attempt_at:null}).where('id','=',eventId).execute();
 });
}
