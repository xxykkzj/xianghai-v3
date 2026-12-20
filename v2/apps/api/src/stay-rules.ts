import { recordStayRuleFailure,enqueueStayRuleFailures,type RuleFailureContext } from './stay-rule-failures.js';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { fromKysely } from 'pg-boss';
import { businessDateAt, evaluateStayRules } from '@hms/domain';
import type { Runtime } from './runtime.js';
import type { ReservationTransaction } from './reservation-common.js';
import { dateInterval } from './reservation-common.js';
import { readStaySettings } from './stay-settings.js';
import { actualOpen, appendStayEvent, finishStayOperation, lockStayContext, syncStayHolds } from './stay-common.js';
import { checkOutStays } from './stay-operations.js';
import { ApiFailure } from './errors.js';
type RuleSubject={id:string;kind:'STAY'|'OCCUPANT';stayId:string;plannedDuring:{from:string;to:string}};
async function recordRule(runtime:Runtime,db:ReservationTransaction,subject:RuleSubject,rule:'NO_SHOW'|'OVERDUE',outcome:'APPLIED'|'NOTIFIED'|'BLOCKED',version:number,at:Date){
 const day=businessDateAt(at);const old=await db.selectFrom('stay_rule_execution').select('id').where('rule','=',rule).where('subject_kind','=',subject.kind).where('subject_id','=',subject.id).where('business_date','=',day).where('outcome','=',outcome).executeTakeFirst();if(old)return false;
 const eventId=await appendStayEvent(db,subject.stayId,`${rule}_${outcome}`,null,at,{rule,outcome,settingsVersion:version,businessDate:day,plannedDuring:subject.plannedDuring},subject.kind==='OCCUPANT'?subject.id:null);
 const id=randomUUID();await db.insertInto('stay_rule_execution').values({id,rule,subject_kind:subject.kind,subject_id:subject.id,business_date:day,settings_version:version,outcome,event_id:eventId}).execute();
 await db.insertInto('audit_event').values({actor_id:null,action:`stay.rule.${rule.toLowerCase()}`,entity_type:'room_stay',entity_id:subject.stayId,before_after:{outcome,settingsVersion:version,businessDate:day,subjectId:subject.id},request_id:id}).execute();
 await db.insertInto('outbox').values({id,topic:`stay.rule.${rule.toLowerCase()}`,payload:{entityType:'room_stay',entityId:subject.stayId,subjectId:subject.id,outcome,text:rule==='NO_SHOW'?'未到规则已检查，请前台核对住宿安排与待处理房卡。':'逾期住宿已检查，请前台核对实际离开和待收回房卡。'},last_error:null,completed_at:null}).execute();
 if(!await runtime.boss.send(runtime.outboxQueue,{eventId:id},{db:fromKysely(db)}))throw new Error('OUTBOX_ENQUEUE_FAILED');return true;
}
/** Internal worker entry; the optional ID scope is for isolated tests. */
export async function runStayRules(runtime:Runtime,now=new Date(),onlyReservationIds?:readonly string[]){
 const summary={scanned:0,completed:0,staleSkipped:0,failed:0,recordingFailed:0};
 const snapshot=(await readStaySettings(runtime.db)).settings,day=businessDateAt(now),localTime=new Date(now.getTime()+8*3600000).toISOString().slice(11,16);
 const noShowDue=(alias:'s'|'o')=>sql<boolean>`${snapshot.noShowEnabled} and ${sql.ref(`${alias}.actual_check_in_at`)} is null and (${sql.ref(`${alias}.during`)} is not null) and (lower(${sql.ref(`${alias}.during`)}) < ${day}::date or (lower(${sql.ref(`${alias}.during`)}) = ${day}::date and ${localTime} >= ${snapshot.noShowLocalTime}))`;
 const overdueDue=(alias:'s'|'o')=>sql<boolean>`${sql.ref(`${alias}.actual_check_in_at`)} is not null and ${sql.ref(`${alias}.actual_check_out_at`)} is null and upper(${sql.ref(`${alias}.during`)}) < ${day}::date`;
 // Read-only due-candidate snapshot avoids locking every future reservation each minute.
 // The setting and all business facts are checked again after the candidate's locks are held.
 let query=runtime.db.selectFrom('reservation as r').select('r.id').where(eb=>eb.or([
  eb.exists(eb.selectFrom('room_stay as s').select('s.id').whereRef('s.reservation_id','=','r.id').where('s.active','=',true).where('s.capacity_retained','=',false).where(inner=>inner.or([
   inner.and([inner('r.mode','=','ROOM_BLOCK'),inner.or([noShowDue('s'),overdueDue('s')])]),
   inner.and([inner('r.mode','=','PERSON'),inner.exists(inner.selectFrom('room_stay_occupant as o').select('o.id').whereRef('o.room_stay_id','=','s.id').where('o.active','=',true).where(subject=>subject.or([noShowDue('o'),overdueDue('o')])))]),
  ]))),
  eb.exists(eb.selectFrom('stay_rule_failure as failure').select('failure.id').whereRef('failure.reservation_id','=','r.id').where('failure.resolved_at','is',null)),
 ]));
 if(onlyReservationIds){if(!onlyReservationIds.length)return summary;query=query.where('r.id','in',[...onlyReservationIds]);}
 const reservations=await query.orderBy('r.id').execute();summary.scanned=reservations.length;
 for(const candidate of reservations){
  const failureContext:RuleFailureContext={reservationId:candidate.id,rule:'EVALUATION',subjectKind:'RESERVATION',subjectId:candidate.id,settingsVersion:null};
  try{await runtime.db.transaction().execute(async db=>{
   const process=async()=>{
   // Rules read the setting under a share lock so switching it off cannot race an already authorized decision.
   await db.selectFrom('stay_settings').select('singleton').where('singleton','=',true).forShare().execute();const {settings}=await readStaySettings(db);failureContext.settingsVersion=settings.version;
   const r=await db.selectFrom('reservation').select('version').where('id','=',candidate.id).executeTakeFirst();if(!r)return;
   const context=await lockStayContext(db,candidate.id,r.version);const stayIds=context.stays.filter(s=>s.active).map(s=>s.id);if(!stayIds.length)return;
   const cards=await db.selectFrom('key_card').select('room_stay_id').where('room_stay_id','in',stayIds).where('state','in',['ISSUED','LOST']).execute();
   const changedStays=new Set<string>();const changedOccupants:string[]=[];
   for(const stay of context.stays.filter(s=>s.active&&!s.capacity_retained)){
    const people=context.occupants.filter(o=>o.room_stay_id===stay.id&&o.active);
    const subjects=context.reservation.mode==='ROOM_BLOCK'?[{id:stay.id,kind:'STAY' as const,actualIn:stay.actual_check_in_at,actualOut:stay.actual_check_out_at,during:stay.during}]:people.map(o=>({id:o.id,kind:'OCCUPANT' as const,actualIn:o.actual_check_in_at,actualOut:o.actual_check_out_at,during:o.during}));
    const overdue:string[]=[];let blockOverdue=false;
    for(const subject of subjects){
     const actions=evaluateStayRules({plannedDuring:dateInterval(subject.during),actualCheckInAt:subject.actualIn?.toISOString()??null,actualCheckOutAt:subject.actualOut?.toISOString()??null,active:true,capacityRetained:stay.capacity_retained,unresolvedCards:cards.some(c=>c.room_stay_id===stay.id)},settings,now);
     for(const action of actions){
      failureContext.rule=action.startsWith('NO_SHOW')?'NO_SHOW':'OVERDUE';failureContext.subjectKind=subject.kind;failureContext.subjectId=subject.id;
      const ref={id:subject.id,kind:subject.kind,stayId:stay.id,plannedDuring:dateInterval(subject.during)};
      if(action==='NO_SHOW'||action==='NO_SHOW_BLOCKED'){
       const applied=action==='NO_SHOW';if(!await recordRule(runtime,db,ref,'NO_SHOW',applied?'APPLIED':'BLOCKED',settings.version,now))continue;
       if(!applied)continue;
       if(subject.kind==='OCCUPANT'){await db.updateTable('room_stay_occupant').set({active:false,release_kind:'NO_SHOW',release_reason:'超过已配置的未到判定时间',version:sql<number>`version+1`,updated_at:now}).where('id','=',subject.id).execute();changedOccupants.push(subject.id);}
       else await db.updateTable('room_stay').set({status:'NO_SHOW',release_kind:'NO_SHOW',release_reason:'超过已配置的未到判定时间',version:sql<number>`version+1`,updated_at:now}).where('id','=',stay.id).execute();
       changedStays.add(stay.id);
      }else{
       const applied=action==='OVERDUE_CHECKOUT';if(!await recordRule(runtime,db,ref,'OVERDUE',applied?'APPLIED':'NOTIFIED',settings.version,now))continue;
       if(applied){if(subject.kind==='STAY')blockOverdue=true;else overdue.push(subject.id);}
      }
     }
    }
    if(changedStays.has(stay.id)){
     if(context.reservation.mode==='PERSON'){
      const current=await db.selectFrom('room_stay_occupant').selectAll().where('room_stay_id','=',stay.id).execute();const active=current.filter(o=>o.active);const hasActual=current.some(o=>o.actual_check_in_at!==null&&o.release_kind!=='UNUSED');const status=active.some(actualOpen)?'IN_HOUSE':active.length?'RESERVED':hasActual?(current.some(o=>o.release_kind==='MOVED')?'MOVED':'CHECKED_OUT'):'NO_SHOW';
      await db.updateTable('room_stay').set({status,version:sql<number>`version+1`,updated_at:now,...(!active.length?{release_kind:status==='CHECKED_OUT'?'CHECKED_OUT' as const:status==='MOVED'?'MOVED' as const:'NO_SHOW' as const,release_reason:'未到规则结束剩余待入住安排'}:{})}).where('id','=',stay.id).execute();
     }
     await syncStayHolds(db,stay.id);
    }
    if(blockOverdue||overdue.length){
     const currentReservation=await db.selectFrom('reservation').select('version').where('id','=',candidate.id).executeTakeFirstOrThrow();const currentStay=await db.selectFrom('room_stay').select('version').where('id','=',stay.id).executeTakeFirstOrThrow();
     const common={stayId:stay.id,expectedStayVersion:currentStay.version,returnCardIds:[],capacityDisposition:'RELEASE' as const};
     await checkOutStays(db,candidate.id,null,{expectedVersion:currentReservation.version,occurrence:{kind:'NOW'},selections:[blockOverdue?{...common,scope:'ROOM'}:{...common,scope:'PEOPLE',occupantIds:overdue}]},now);
    }
   }
   if(changedStays.size)await finishStayOperation(db,candidate.id,'NO_SHOW_APPLIED',null,now,[...changedStays],changedOccupants,[],'按已配置未到规则处理');
   await sql`set constraints all immediate`.execute(db);
   };
   await process();
   await db.updateTable('stay_rule_failure').set({resolved_at:new Date()}).where('reservation_id','=',candidate.id).where('resolved_at','is',null).execute();
  });summary.completed++;}catch(error){
   if(error instanceof ApiFailure&&error.code==='STALE_VERSION'){summary.staleSkipped++;continue;}
   summary.failed++;
   try{await recordStayRuleFailure(runtime,failureContext,error,now);}catch{summary.recordingFailed++;runtime.log({level:'error',code:'RULE_FAILURE_RECORD_FAILED',reservationId:candidate.id});}
  }
 }
 await enqueueStayRuleFailures(runtime,onlyReservationIds);
 if(summary.failed)runtime.log({level:'warn',code:'STAY_RULE_BATCH_PARTIAL_FAILURE',...summary});
 // A globally unavailable failure store remains a visible, bounded worker failure, after every candidate was attempted.
 if(summary.recordingFailed)throw new Error('RULE_FAILURE_RECORD_FAILED');
 return summary;
}
export async function startStayRuleWorker(runtime:Runtime){
 const queue=`${runtime.outboxQueue}.stay-rules`;await runtime.boss.createQueue(queue,{retryLimit:5,retryDelay:10,retryBackoff:true,expireInSeconds:120});
 await runtime.boss.work(queue,{transactional:false,pollingIntervalSeconds:1},async jobs=>{if(jobs.length)await runStayRules(runtime);});
 await runtime.boss.schedule(queue,'* * * * *',{}, {tz:'Asia/Shanghai'});
}
