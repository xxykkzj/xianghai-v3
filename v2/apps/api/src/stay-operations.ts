import { prepareStayReasons, protectedStayReasonText, stayReasonDetails } from './stay-reasons.js';
import { lockBlacklistCatalog } from './blacklist-lock.js';
import { afterActualDeparture, cancelPendingRoomCheckouts } from './room-checkout.js';
import { cardRiskIntent, requireCardRiskConfirmation, withCardRiskAudit } from './card-risk.js';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { CheckInSchema, CheckOutSchema, MarkStayUnusedSchema } from '@hms/contracts';
import { businessDateAt } from '@hms/domain';
import type { ReservationTransaction, ReservationChange } from './reservation-common.js';
import { dateInterval } from './reservation-common.js';
import { ApiFailure } from './errors.js';
import { requireVersion } from './inventory-common.js';
import { blacklistMatches, isBlacklistCleared } from './reservation-read.js';
import { requireCardsReturned, requireLedgerClearance, withRoomClearance } from './reservation-locks.js';
import { actualOpen, appendStayEvent, cleaningForDeparture, closedRange, finishStayOperation, lockStayContext, occurrenceAt, stayClock, pending, requireActualSpace, selectStay, syncStayHolds, type StayRow } from './stay-common.js';
import { requireStayCardReady } from './stay-cards.js';
export async function checkInStays(db:ReservationTransaction,id:string,actor:string,input:z.infer<typeof CheckInSchema>,now?:Date):Promise<ReservationChange>{
 await lockBlacklistCatalog(db,'share');
 const context=await lockStayContext(db,id,input.expectedVersion);now=await stayClock(db,now);const at=occurrenceAt(input.occurrence,now);const day=businessDateAt(at);
 if(context.reservation.status!=='ACTIVE')throw new ApiFailure(409,'RESERVATION_STATE_CONFLICT');
 const selections=input.selections.map(s=>selectStay(context,s,'CHECK_IN'));
 const selectedIds=selections.flatMap(s=>s.occupants.map(o=>o.member_id));const selectedMembers=context.members.filter(m=>selectedIds.includes(m.id));
 const personVersions=new Map((selectedMembers.length?await db.selectFrom('person').select(['id','version']).where('id','in',selectedMembers.map(m=>m.person_id)).execute():[]).map(p=>[p.id,p.version]));
 const matches=await blacklistMatches(db,selectedMembers);const blocked=selectedMembers.filter(m=>{const assessment=matches.get(m.id)!;return assessment.count>0&&(!assessment.complete||!isBlacklistCleared(m,assessment.matches,personVersions.get(m.person_id)!));});
 if(blocked.length)throw new ApiFailure(409,'BLACKLIST_CLEARANCE_REQUIRED',{memberIds:blocked.map(m=>m.id)});
 for(const {stay,occupants} of selections){
  const during=dateInterval(stay.during);if(day<during.from||day>=during.to||occupants.some(o=>{const d=dateInterval(o.during);return day<d.from||day>=d.to;}))throw new ApiFailure(409,'DATE_OUTSIDE_RESERVATION',{stayId:stay.id,during});
  await requireStayCardReady(db,stay,at,input.occurrence.kind==='BACKFILL');await requireActualSpace(db,stay,occupants,at);
 }
 prepareStayReasons(db,actor,input);
 const risk=await requireCardRiskConfirmation(db,'CHECK_IN',{id,...cardRiskIntent(input)},selections.map(({stay})=>({roomId:stay.room_id,during:dateInterval(stay.during),normalStayId:stay.id,actualFrom:at})),input.cardRiskConfirmation);
 if(input.occurrence.kind==='NOW')await cancelPendingRoomCheckouts(db,selections.map(s=>s.stay.room_id));
 return withCardRiskAudit(await recordCheckIn(db,id,actor,selections,input.occurrence,at,now),risk);
}

export async function recordCheckIn(db: ReservationTransaction, id: string, actor: string,
 selections: ReturnType<typeof selectStay>[], occurrence: z.infer<typeof CheckInSchema>['occurrence'], at: Date, now: Date) {
 for(const {stay,occupants} of selections){
  if(occupants.length)await db.updateTable('room_stay_occupant').set({actual_check_in_at:at,actual_check_out_at:null,version:sql<number>`version+1`,updated_at:now}).where('id','in',occupants.map(o=>o.id)).execute();
  await db.updateTable('room_stay').set({status:'IN_HOUSE',actual_check_in_at:stay.actual_check_in_at&&stay.actual_check_in_at<at?stay.actual_check_in_at:at,actual_check_out_at:null,capacity_retained:false,capacity_retention_event_id:null,version:sql<number>`version+1`,updated_at:now}).where('id','=',stay.id).execute();
  if(occupants.length)for(const o of occupants)await appendStayEvent(db,stay.id,'CHECKED_IN',actor,at,{occurrence:occurrence.kind},o.id);
  else await appendStayEvent(db,stay.id,'CHECKED_IN',actor,at,{mode:'ROOM_BLOCK'});
 }
 return finishStayOperation(db,id,'CHECKED_IN',actor,at,selections.map(s=>s.stay.id),selections.flatMap(s=>s.occupants.map(o=>o.id)),[],occurrence.kind==='BACKFILL'?occurrence.reason:null);
}
async function markReturnRequired(db:ReservationTransaction,stay:StayRow,cardIds:string[]|null,at:Date){
 const cards=await db.selectFrom('key_card').selectAll().where('room_stay_id','=',stay.id).where('state','in',['ISSUED','LOST']).orderBy('id').forUpdate().execute();
 if(cardIds&&cardIds.some(id=>!cards.some(c=>c.id===id)))throw new ApiFailure(409,'STAY_SELECTION_INVALID',{stayId:stay.id,field:'returnCardIds'});
 const ids=cards.filter(c=>cardIds===null||cardIds.includes(c.id)).map(c=>c.id);
 if(ids.length)await db.updateTable('key_card').set({return_required_at:at,return_reason:'CHECKOUT',version:sql<number>`version+1`,updated_at:new Date()}).where('id','in',ids).execute();
}
/** Used by manual commands and optional overdue processing; actual people and room capacity stay distinct. */
export async function checkOutStays(db:ReservationTransaction,id:string,actor:string|null,input:z.infer<typeof CheckOutSchema>,now?:Date,
 options?:{departingBatchId:string}):Promise<ReservationChange>{
 const context=await lockStayContext(db,id,input.expectedVersion);now=await stayClock(db,now);const at=occurrenceAt(input.occurrence,now);const day=businessDateAt(at);
 const selections=input.selections.map(s=>({...selectStay(context,s,'CHECK_OUT'),input:s}));
 const cleared = await requireLedgerClearance(db, selections.map(s => s.stay.id),
   selections.filter(s => actor && s.input.scope === 'ROOM' && s.input.confirmRoomCardsCleared).map(s => s.stay.id),
   options?.departingBatchId);
 prepareStayReasons(db,actor,input);
 const departures:{roomId:string;eventId:string}[]=[];
 for(const {stay,occupants,input:selection} of selections){
  if(stay.capacity_retained){const retained=await db.selectFrom('stay_event').select('occurred_at').where('id','=',stay.capacity_retention_event_id!).executeTakeFirstOrThrow();if(at<retained.occurred_at||(stay.actual_check_out_at&&at<stay.actual_check_out_at))throw new ApiFailure(409,'STAY_OCCURRENCE_INVALID');}
  if((context.reservation.mode==='ROOM_BLOCK'&&(!stay.actual_check_in_at||stay.actual_check_in_at>at))||occupants.some(o=>!o.actual_check_in_at||o.actual_check_in_at>at))throw new ApiFailure(409,'STAY_OCCURRENCE_INVALID');
  const affected=new Set(occupants.map(o=>o.id));const all=context.occupants.filter(o=>o.room_stay_id===stay.id);const remaining=all.filter(o=>o.active&&!affected.has(o.id));
  const remainingActual=remaining.filter(actualOpen);const remainingPending=remaining.filter(pending);
  const latestDeparture=all.reduce((latest,o)=>o.actual_check_out_at&&o.actual_check_out_at>latest?o.actual_check_out_at:latest,at);const closedDay=businessDateAt(latestDeparture);
  const last=remainingActual.length===0;const whole=selection.scope==='ROOM';
  if(!whole&&stay.exclusive&&last&&!remainingPending.length&&!selection.capacityDisposition)throw new ApiFailure(409,'CAPACITY_DISPOSITION_REQUIRED',{stayId:stay.id});
  const keep=!whole&&stay.exclusive&&last&&!remainingPending.length&&selection.capacityDisposition==='KEEP';
  if(keep&&at<latestDeparture)throw new ApiFailure(409,'STAY_OCCURRENCE_INVALID');
  if(keep&&(context.reservation.status!=='ACTIVE'||!actor||day>=dateInterval(stay.during).to))throw new ApiFailure(409,'STAY_STATE_CONFLICT',{stayId:stay.id,reason:'当前订单或计划结束日不允许保留包房容量。'});
  for(const o of occupants){
   await db.updateTable('room_stay_occupant').set({active:false,actual_check_out_at:at,release_kind:'CHECKED_OUT',release_reason:'前台登记退房',...closedRange(o.during,day),version:sql<number>`version+1`,updated_at:now}).where('id','=',o.id).execute();
   const event=await appendStayEvent(db,stay.id,'CHECKED_OUT',actor,at,{plannedDuring:dateInterval(o.during)},o.id);await cleaningForDeparture(db,stay,event,o.id,actor,at);departures.push({roomId:stay.room_id,eventId:event});
  }
  if(context.reservation.mode==='ROOM_BLOCK'){
   const event=await appendStayEvent(db,stay.id,'CHECKED_OUT',actor,at,{mode:'ROOM_BLOCK'});await cleaningForDeparture(db,stay,event,null,actor,at);departures.push({roomId:stay.room_id,eventId:event});
  }
  if(whole&&remainingPending.length){
   const ids=remainingPending.map(o=>o.id);await db.updateTable('room_stay_occupant').set({active:false,release_kind:'UNUSED',release_reason:'整房退房时结束未到安排',version:sql<number>`version+1`,updated_at:now}).where('id','in',ids).execute();
   for(const o of remainingPending)await appendStayEvent(db,stay.id,'UNUSED',actor,at,{reason:'整房退房时结束未到安排'},o.id);
  }
  if(stay.capacity_retained)await appendStayEvent(db,stay.id,'CAPACITY_RELEASED',actor,at,{disposition:'RELEASE'});
  const capacityEvent=keep?await appendStayEvent(db,stay.id,'CAPACITY_RETAINED',actor,at,{disposition:'KEEP'}):null;
  const open=!whole&&(remainingActual.length>0||remainingPending.length>0||keep);
  if(open){
   await db.updateTable('room_stay').set({status:remainingActual.length?'IN_HOUSE':'RESERVED',actual_check_out_at:remainingActual.length?null:latestDeparture,capacity_retained:keep,capacity_retention_event_id:capacityEvent,version:sql<number>`version+1`,updated_at:now}).where('id','=',stay.id).execute();
  }else{
   await db.updateTable('room_stay').set({status:'CHECKED_OUT',release_kind:'CHECKED_OUT',release_reason:'前台登记退房',actual_check_out_at:stay.capacity_retained?stay.actual_check_out_at:latestDeparture,...closedRange(stay.during,closedDay),capacity_retained:false,capacity_retention_event_id:null,version:sql<number>`version+1`,updated_at:now}).where('id','=',stay.id).execute();
  }
  await syncStayHolds(db,stay.id);await markReturnRequired(db,stay,whole||last?null:selection.returnCardIds,at);
 }
 await afterActualDeparture(db,{departures,actorId:actor,occurrenceKind:input.occurrence.kind,...(input.deviceCheckouts?{deviceCheckouts:input.deviceCheckouts}:{})});
 return withRoomClearance(await finishStayOperation(db,id,'CHECKED_OUT',actor,at,selections.map(s=>s.stay.id),selections.flatMap(s=>s.occupants.map(o=>o.id)),[],input.occurrence.kind==='BACKFILL'?input.occurrence.reason:null), cleared);
}
export async function markUnusedStay(db:ReservationTransaction,id:string,stayId:string,actor:string,input:z.input<typeof MarkStayUnusedSchema>,now?:Date):Promise<ReservationChange>{
 const context=await lockStayContext(db,id,input.expectedVersion);now=await stayClock(db,now);const at=occurrenceAt(input.occurrence,now);const stay=context.stays.find(s=>s.id===stayId);if(!stay)throw new ApiFailure(404,'NOT_FOUND');
 if(input.expectedStayVersion!==undefined)requireVersion(stay.version,input.expectedStayVersion);
 if(!['RESERVED','IN_HOUSE','CHECKED_OUT'].includes(stay.status))throw new ApiFailure(409,'STAY_STATE_CONFLICT');
 const rows=context.occupants.filter(o=>o.room_stay_id===stayId);
 const successors=await db.selectFrom('room_stay').select('id').where('previous_stay_id','=',stayId).where('actual_check_in_at','is not',null).execute();
 if(rows.some(o=>o.release_kind==='MOVED')||successors.length)throw new ApiFailure(409,'STAY_HISTORY_CONFLICT');
 if((stay.actual_check_in_at&&stay.actual_check_in_at>at)||(stay.actual_check_out_at&&stay.actual_check_out_at>at)||rows.some(o=>(o.actual_check_in_at&&o.actual_check_in_at>at)||(o.actual_check_out_at&&o.actual_check_out_at>at)))throw new ApiFailure(409,'STAY_OCCURRENCE_INVALID');
 const cleared = await requireCardsReturned(db,[stayId],input.confirmRoomCardsCleared ? [stayId] : []);
 if(!input.reason.trim())throw new ApiFailure(400,'VALIDATION_ERROR');prepareStayReasons(db,actor,input);const reason=protectedStayReasonText;
 for(const o of rows){
  await db.updateTable('room_stay_occupant').set({active:false,actual_check_out_at:o.actual_check_in_at?(o.actual_check_out_at??at):null,release_kind:'UNUSED',release_reason:reason,version:sql<number>`version+1`,updated_at:now}).where('id','=',o.id).execute();
  await appendStayEvent(db,stayId,'UNUSED',actor,at,{...stayReasonDetails(db,actor),previousState:stay.status},o.id);
 }
 await db.updateTable('room_stay').set({status:'UNUSED',release_kind:'UNUSED',release_reason:reason,actual_check_out_at:stay.actual_check_in_at?(stay.actual_check_out_at??at):null,capacity_retained:false,capacity_retention_event_id:null,version:sql<number>`version+1`,updated_at:now}).where('id','=',stayId).execute();
 await appendStayEvent(db,stayId,'UNUSED',actor,at,{...stayReasonDetails(db,actor),previousState:stay.status});await syncStayHolds(db,stayId);
 return withRoomClearance(await finishStayOperation(db,id,'STAY_UNUSED',actor,at,[stayId],rows.map(o=>o.id),[],reason), cleared);
}
