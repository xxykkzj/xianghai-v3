import { randomUUID } from 'node:crypto';
import type { createDatabase, JsonValue } from '@hms/db';
type OpsDatabase=ReturnType<typeof createDatabase>['db'];
export type OperationKind='BACKUP'|'RESTORE';
export interface OperationObservation {kind:OperationKind;period:string;state:'RUNNING'|'SUCCEEDED'|'FAILED';started_at:Date;finished_at:Date|null;lease_until:Date}
export function operationalPeriod(kind:OperationKind,now:Date):string{
 if(!Number.isFinite(now.getTime()))throw new Error('OPERATION_CLOCK_INVALID');
 const day=new Date(now.getTime()+8*60*60*1000).toISOString().slice(0,10);return kind==='BACKUP'?day:day.slice(0,7);
}
export function summarizeOperations(rows:readonly OperationObservation[],now:Date,recoveryRequired:boolean){
 const alerts:Array<`${OperationKind}_${'MISSING'|'OVERDUE'|'FAILED'|'STALLED'}`>=[];
 const summary=(kind:OperationKind)=>{
  const items=rows.filter(r=>r.kind===kind).sort((a,b)=>b.started_at.getTime()-a.started_at.getTime());
  const last=items[0];const successes=items.filter(r=>r.state==='SUCCEEDED');
  const lastSuccess=successes.sort((a,b)=>(b.finished_at?.getTime()??0)-(a.finished_at?.getTime()??0))[0];
  const due=!successes.some(r=>r.period===operationalPeriod(kind,now));
  if(!lastSuccess)alerts.push(`${kind}_MISSING`);else if(due)alerts.push(`${kind}_OVERDUE`);
  if(last?.state==='FAILED')alerts.push(`${kind}_FAILED`);
  if(last?.state==='RUNNING'&&last.lease_until.getTime()<=now.getTime())alerts.push(`${kind}_STALLED`);
  return {lastSucceededAt:lastSuccess?.finished_at?.toISOString()??null,lastAttemptAt:last?.started_at.toISOString()??null,lastState:last?.state??null,due};
 };
 const backup=summary('BACKUP'),restore=summary('RESTORE');
 return {backup,restore,alerts,automaticDeletionEnabled:false as const,recoveryRequired};
}
/** A unique calendar slot is durable before filesystem/process work. Stale workers cannot finish a newer attempt. */
export async function runScheduledOperation(db:OpsDatabase,kind:OperationKind,now:Date,perform:(run:{id:string;attempt:number})=>Promise<{artifactId?:string;metadata:JsonValue}>):Promise<{state:'SKIPPED'|'SUCCEEDED'|'FAILED';id:string}>{
 const period=operationalPeriod(kind,now);const lease=new Date(now.getTime()+60*60*1000);
 const claimed=await db.transaction().execute(async tx=>{
  const inserted=await tx.insertInto('operational_run').values({id:randomUUID(),kind,period,state:'RUNNING',started_at:now,lease_until:lease}).onConflict(oc=>oc.columns(['kind','period']).doNothing()).returning('id').executeTakeFirst();
  const row=await tx.selectFrom('operational_run').selectAll().where('kind','=',kind).where('period','=',period).forUpdate().executeTakeFirstOrThrow();
  const fresh=inserted!==undefined;
  if(row.state==='SUCCEEDED'||(!fresh&&row.state==='RUNNING'&&row.lease_until.getTime()>now.getTime()))return {id:row.id,attempt:0};
  if(fresh)return {id:row.id,attempt:row.attempts};
  const attempt=row.attempts+1;
  await tx.updateTable('operational_run').set({state:'RUNNING',attempts:attempt,started_at:now,lease_until:lease,finished_at:null,error_code:null,metadata:{}}).where('id','=',row.id).execute();
  return {id:row.id,attempt};
 });
 if(!claimed.attempt)return {state:'SKIPPED',id:claimed.id};
 try{
  const result=await perform(claimed);
  const saved=await db.updateTable('operational_run').set({state:'SUCCEEDED',finished_at:new Date(),artifact_id:result.artifactId??null,metadata:result.metadata}).where('id','=',claimed.id).where('state','=','RUNNING').where('attempts','=',claimed.attempt).executeTakeFirst();
  return {state:saved.numUpdatedRows===1n?'SUCCEEDED':'SKIPPED',id:claimed.id};
 }catch{
  await db.updateTable('operational_run').set({state:'FAILED',finished_at:new Date(),error_code:kind==='BACKUP'?'BACKUP_FAILED':'RESTORE_FAILED'}).where('id','=',claimed.id).where('state','=','RUNNING').where('attempts','=',claimed.attempt).execute();
  return {state:'FAILED',id:claimed.id};
 }
}
