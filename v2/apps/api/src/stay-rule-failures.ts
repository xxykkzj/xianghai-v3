import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { fromKysely } from 'pg-boss';
import { businessDateAt } from '@hms/domain';
import type { StayRuleFailureTable } from '@hms/db';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
export interface RuleFailureContext { reservationId:string;rule:StayRuleFailureTable['rule'];subjectKind:StayRuleFailureTable['subject_kind'];subjectId:string;settingsVersion:number|null }
/** Exceptions can contain SQL values and private input. Only our codes and SQLSTATE cross this boundary. */
export function ruleFailureCode(error:unknown):string {
 if(error instanceof ApiFailure)return error.code;
 if(typeof error==='object'&&error!==null&&'code' in error&&typeof error.code==='string'&&/^[0-9A-Z]{5}$/.test(error.code))return `PG_${error.code}`;
 if(error instanceof Error&&error.message==='OUTBOX_ENQUEUE_FAILED')return 'OUTBOX_ENQUEUE_FAILED';
 return 'RULE_EXECUTION_FAILED';
}
export async function recordStayRuleFailure(runtime:Runtime,context:RuleFailureContext,error:unknown,now:Date){
 const code=ruleFailureCode(error),day=businessDateAt(now),id=randomUUID(),observedAt=new Date();
 await runtime.db.transaction().execute(async db=>{
  const inserted=await db.insertInto('stay_rule_failure').values({id,reservation_id:context.reservationId,rule:context.rule,subject_kind:context.subjectKind,subject_id:context.subjectId,business_date:day,settings_version:context.settingsVersion,error_code:code,first_seen_at:observedAt,last_seen_at:observedAt}).onConflict(oc=>oc.columns(['reservation_id','business_date','rule','error_code']).doNothing()).returning('id').executeTakeFirst();
  if(!inserted){await db.updateTable('stay_rule_failure').set({last_seen_at:sql<Date>`greatest(last_seen_at,${observedAt})`,attempts:sql<number>`attempts+1`,resolved_at:null}).where('reservation_id','=',context.reservationId).where('business_date','=',day).where('rule','=',context.rule).where('error_code','=',code).execute();return;}
  await db.insertInto('audit_event').values({actor_id:null,action:'stay.rule.failed',entity_type:'reservation',entity_id:context.reservationId,before_after:{failureId:id,rule:context.rule,subjectKind:context.subjectKind,subjectId:context.subjectId,businessDate:day,errorCode:code},request_id:id}).execute();
  const reservation=await db.selectFrom('reservation').select('reference').where('id','=',context.reservationId).executeTakeFirstOrThrow();
  await db.insertInto('outbox').values({id,topic:'stay.rule.failed',payload:{reservationReference:reservation.reference,ruleName:context.rule==='NO_SHOW'?'未到处理':'逾期处理',entityType:'reservation',entityId:context.reservationId,failureId:id,rule:context.rule,businessDate:day,errorCode:code,text:'住宿规则曾处理失败，请前台核对订单与当前处理状态；其他订单继续处理。'},last_error:null,completed_at:null}).execute();
  await sql`set constraints all immediate`.execute(db);
 });
}
/** Persisted outbox exists even when enqueueing fails; at most five enqueue attempts per failure. */
export async function enqueueStayRuleFailures(runtime:Runtime,onlyReservationIds?:readonly string[]){
 let query=runtime.db.selectFrom('stay_rule_failure').select('id').where('notification_queued_at','is',null).where('notification_attempts','<',5);
 if(onlyReservationIds){if(!onlyReservationIds.length)return;query=query.where('reservation_id','in',[...onlyReservationIds]);}
 const pending=await query.orderBy('first_seen_at').orderBy('id').limit(100).execute();
 for(const candidate of pending){
  try{await runtime.db.transaction().execute(async db=>{
   const row=await db.selectFrom('stay_rule_failure').selectAll().where('id','=',candidate.id).forUpdate().executeTakeFirstOrThrow();if(row.notification_queued_at!==null||row.notification_attempts>=5)return;
   await db.updateTable('stay_rule_failure').set({notification_attempts:row.notification_attempts+1}).where('id','=',row.id).execute();
   await sql`savepoint rule_failure_notification`.execute(db);
   try{
    if(!await runtime.boss.send(runtime.outboxQueue,{eventId:row.id},{db:fromKysely(db)}))throw new Error('OUTBOX_ENQUEUE_FAILED');
    await db.updateTable('stay_rule_failure').set({notification_queued_at:new Date()}).where('id','=',row.id).execute();
    await db.updateTable('outbox').set({state:'PENDING',last_error:null}).where('id','=',row.id).where('state','!=','SENT').execute();
    await sql`release savepoint rule_failure_notification`.execute(db);
   }catch{
    await sql`rollback to savepoint rule_failure_notification`.execute(db);await sql`release savepoint rule_failure_notification`.execute(db);
    await db.updateTable('outbox').set({state:'FAILED',last_error:'RULE_NOTIFICATION_ENQUEUE_FAILED'}).where('id','=',row.id).where('state','!=','SENT').execute();
    runtime.log({level:'error',code:'RULE_NOTIFICATION_ENQUEUE_FAILED',failureId:row.id,attempt:row.notification_attempts+1});
   }
  });}catch{runtime.log({level:'error',code:'RULE_NOTIFICATION_RECORD_FAILED',failureId:candidate.id});}
 }
}
