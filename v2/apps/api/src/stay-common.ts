import { currentStayReason, prepareStayReasons, stayReasonDetails } from './stay-reasons.js';
import { randomUUID } from 'node:crypto';
import { sql, type Selectable } from 'kysely';
import type { RoomStayTable, RoomStayOccupantTable, JsonValue } from '@hms/db';
import { businessDateAt, redactSensitiveText, resolveStayOccurrence, closeStayPeriod } from '@hms/domain';
import { ApiFailure } from './errors.js';
import { asJson, requireVersion } from './inventory-common.js';
import { dateInterval, pgRange, type ReservationDatabase, type ReservationTransaction, type ReservationChange } from './reservation-common.js';
import { lockReservation } from './reservation-locks.js';
import { reservationView } from './reservation-read.js';
export type StayRow=Selectable<RoomStayTable>;
export type OccupantRow=Selectable<RoomStayOccupantTable>;
export type Occurrence={kind:'NOW'}|{kind:'BACKFILL';occurredAt:string;reason:string};
export type Selection={scope:'ROOM';stayId:string;expectedStayVersion:number}|{scope:'PEOPLE';stayId:string;expectedStayVersion:number;occupantIds:string[]};
export async function stayClock(db: ReservationDatabase, injected?: Date): Promise<Date> {
 return injected ?? (await sql<{ at: Date }>`select clock_timestamp() as at`.execute(db)).rows[0]!.at;
}
export function occurrenceAt(input:Occurrence|undefined,now=new Date()){
 try{return resolveStayOccurrence(input??{kind:'NOW'},now);}catch{throw new ApiFailure(400,'STAY_OCCURRENCE_INVALID');}
}
export function historicalInterval(during:string,emptyOn:string|null){return during==='empty'?{from:emptyOn!,to:emptyOn!}:dateInterval(during);}
export function closedRange(during:string,day:string){
 try{const closed=closeStayPeriod(dateInterval(during),day);return {during:closed.emptyOn?'empty':pgRange(closed.during),empty_on:closed.emptyOn};}
 catch{throw new ApiFailure(409,'STAY_OCCURRENCE_INVALID');}
}
export const actualOpen=(o:OccupantRow)=>o.active&&o.actual_check_in_at!==null&&o.actual_check_out_at===null;
export const pending=(o:OccupantRow)=>o.active&&o.actual_check_in_at===null;
export async function lockStayContext(db:ReservationTransaction,id:string,expectedVersion:number,extraRooms:string[]=[]){
 const reservation=await lockReservation(db,id,expectedVersion,extraRooms);
 const members=await db.selectFrom('reservation_member').selectAll().where('reservation_id','=',id).orderBy('id').forUpdate().execute();
 const people=[...new Set(members.map(m=>m.person_id))].sort();
 if(people.length)await db.selectFrom('person').select('id').where('id','in',people).orderBy('id').forNoKeyUpdate().execute();
 const stays=await db.selectFrom('room_stay').selectAll().where('reservation_id','=',id).orderBy('id').forUpdate().execute();
 const occupants=await db.selectFrom('room_stay_occupant').selectAll().where('reservation_id','=',id).orderBy('id').forUpdate().execute();
 return {reservation,members,stays,occupants};
}
export function selectStay(context:Awaited<ReturnType<typeof lockStayContext>>,selection:Selection,operation:'CHECK_IN'|'CHECK_OUT'|'MOVE'){
 const stay=context.stays.find(s=>s.id===selection.stayId);if(!stay)throw new ApiFailure(404,'NOT_FOUND');requireVersion(stay.version,selection.expectedStayVersion);
 if(context.reservation.mode==='ROOM_BLOCK'){
  if(selection.scope!=='ROOM'||(operation==='CHECK_IN'?stay.status!=='RESERVED':stay.status!=='IN_HOUSE'))throw new ApiFailure(409,'STAY_SELECTION_INVALID');
  return {stay,occupants:[]};
 }
 if(operation==='CHECK_OUT'&&stay.capacity_retained&&selection.scope==='ROOM')return {stay,occupants:[]};
 const eligible=context.occupants.filter(o=>o.room_stay_id===stay.id&&(operation==='CHECK_IN'?pending(o):actualOpen(o)));
 const selected=selection.scope==='PEOPLE'?eligible.filter(o=>selection.occupantIds.includes(o.id)):eligible;
 if(!selected.length||(selection.scope==='PEOPLE'&&(new Set(selection.occupantIds).size!==selection.occupantIds.length||selected.length!==selection.occupantIds.length)))throw new ApiFailure(409,'STAY_SELECTION_INVALID');
 return {stay,occupants:selected};
}
export async function appendStayEvent(db:ReservationTransaction,stayId:string,type:string,actor:string|null,at:Date,details:JsonValue={},occupantId:string|null=null){
 const id=randomUUID();await db.insertInto('stay_event').values({id,room_stay_id:stayId,type,actor_id:actor,occurred_at:at,occupant_id:occupantId,details:{...(details!==null&&typeof details==='object'&&!Array.isArray(details)?details:{value:details}),...stayReasonDetails(db,actor)}}).execute();return id;
}
export async function cleaningForDeparture(db:ReservationTransaction,stay:StayRow,eventId:string,occupantId:string|null,actor:string|null,at:Date){
 let task=await db.selectFrom('task').selectAll().where('room_id','=',stay.room_id).where('type','=','CLEANING').where('status','in',['PENDING','IN_PROGRESS']).forUpdate().executeTakeFirst();
 if(!task)task=await db.insertInto('task').values({id:randomUUID(),room_id:stay.room_id,type:'CLEANING',status:'PENDING',created_by:actor}).returningAll().executeTakeFirstOrThrow();
 await db.insertInto('task_source').values({id:randomUUID(),task_id:task.id,stay_event_id:eventId,room_stay_id:stay.id,occupant_id:occupantId,occurred_at:at}).onConflict(oc=>oc.column('stay_event_id').doNothing()).execute();
 return task.id;
}
/** Rebuild finite claims from the selected stay's facts; no other stay's reservation is excluded. */
export async function syncStayHolds(db:ReservationTransaction,stayId:string){
 const stay=await db.selectFrom('room_stay').selectAll().where('id','=',stayId).executeTakeFirstOrThrow();
 const people=await db.selectFrom('room_stay_occupant').selectAll().where('room_stay_id','=',stayId).execute();
 const ids=people.map(o=>o.id);
 if(ids.length)await db.updateTable('person_hold').set({active:false}).where('occupant_id','in',ids).execute();
 await db.updateTable('bed_hold').set({active:false}).where('room_stay_id','=',stayId).execute();
 for(const person of people.filter(o=>o.active)){
  const old=await db.selectFrom('person_hold').select('id').where('occupant_id','=',person.id).orderBy('id').executeTakeFirst();
  if(old)await db.updateTable('person_hold').set({active:true,during:person.during}).where('id','=',old.id).execute();
  else await db.insertInto('person_hold').values({id:randomUUID(),occupant_id:person.id,person_id:person.person_id,during:person.during,active:true}).execute();
 }
 if(!stay.active)return;
 const targets=stay.exclusive?(await db.selectFrom('bed').select('id').where('room_id','=',stay.room_id).where('active','=',true).execute()).map(b=>({bedId:b.id,occupantId:null,during:stay.during})):
  people.filter(o=>o.active).map(o=>({bedId:o.bed_id,occupantId:o.id,during:o.during}));
 for(const target of targets){
  let query=db.selectFrom('bed_hold').select('id').where('room_stay_id','=',stayId).where('bed_id','=',target.bedId);query=target.occupantId===null?query.where('occupant_id','is',null):query.where('occupant_id','=',target.occupantId);
  const old=await query.orderBy('id').executeTakeFirst();
  if(old)await db.updateTable('bed_hold').set({active:true,during:target.during}).where('id','=',old.id).execute();
  else await db.insertInto('bed_hold').values({id:randomUUID(),room_stay_id:stayId,room_id:stay.room_id,bed_id:target.bedId,occupant_id:target.occupantId,during:target.during,active:true}).execute();
 }
}
export async function finishStayOperation(db:ReservationTransaction,reservationId:string,type:string,actor:string|null,at:Date,affectedStayIds:string[],affectedOccupantIds:string[],createdStayIds:string[]=[],reason:string|null=null):Promise<ReservationChange>{
 // Actor-null callers only produce fixed system text; user explanations require a live transaction context.
 const protectedReason=currentStayReason(db,actor)??(actor&&reason?prepareStayReasons(db,actor,{reason}):undefined);
 const operationId=protectedReason?.eventId??randomUUID();const recordedAt=new Date();
 await db.updateTable('reservation').set({version:sql<number>`version+1`,updated_at:recordedAt}).where('id','=',reservationId).execute();
 await db.insertInto('reservation_event').values({id:operationId,reservation_id:reservationId,type,actor_id:actor,occurred_at:at,details:{affectedStayIds,affectedOccupantIds,createdStayIds,...(protectedReason?{...stayReasonDetails(db,actor),reasonProtected:asJson(protectedReason.envelope)}:{reason:reason?redactSensitiveText(reason):null})}}).execute();
 const roomIds=(await db.selectFrom('room_stay').select('room_id').where('id','in',affectedStayIds).execute()).map(s=>s.room_id);
 const tasks=roomIds.length?await db.selectFrom('task').selectAll().where('room_id','in',roomIds).where('type','=','CLEANING').where('status','in',['PENDING','IN_PROGRESS']).execute():[];
 const pendingCards=await db.selectFrom('key_card').selectAll().where('room_stay_id','in',affectedStayIds).where('state','in',['ISSUED','LOST']).where('return_required_at','is not',null).execute();
 return {status:200,body:asJson({...await reservationView(db,reservationId),operation:{id:operationId,type,occurredAt:at.toISOString(),recordedAt:recordedAt.toISOString(),affectedStayIds,affectedOccupantIds,createdStayIds},cleaningTasks:tasks.map(t=>({id:t.id,roomId:t.room_id,status:t.status})),pendingReturnCards:pendingCards.map(c=>({id:c.id,stayId:c.room_stay_id,roomId:c.room_id,state:c.state}))}),entityType:'reservation',entityId:reservationId,...(protectedReason?{protectedReason}:{}),audit:{operationId,type,affectedStayIds,affectedOccupantIds,createdStayIds}};
}
/** Check the real timeline as well as current holds; a backfill may conflict with a closed historic use. */
export async function requireActualSpace(db:ReservationDatabase,stay:StayRow,people:OccupantRow[],at:Date){
 const room=await db.selectFrom('room as r').innerJoin('building as b','b.id','r.building_id').innerJoin('floor as f','f.id','r.floor_id').leftJoin('room_type as t','t.id','r.room_type_id').select(['r.kind','r.archived_at','b.archived_at as building_archived','f.archived_at as floor_archived','t.archived_at as type_archived']).where('r.id','=',stay.room_id).executeTakeFirst();
 if(!room||room.kind!=='GUEST'||room.archived_at||room.building_archived||room.floor_archived||room.type_archived)throw new ApiFailure(409,'ROOM_NOT_AVAILABLE');
 const maintenance=await db.selectFrom('task').select('id').where('room_id','=',stay.room_id).where('blocking_from','<=',at).where(eb=>eb.or([eb('blocking_released_at','is',null),eb('blocking_released_at','>',at)])).executeTakeFirst();
 if(maintenance)throw new ApiFailure(409,'TASK_MAINTENANCE_BLOCKED',{roomId:stay.room_id});
 const today=businessDateAt(at);
 const closure=await db.selectFrom('room_closure').select('id').where('room_id','=',stay.room_id).where('active','=',true).where(sql<boolean>`during @> ${today}::date`).executeTakeFirst();if(closure)throw new ApiFailure(409,'ALLOCATION_CLOSED',{roomId:stay.room_id});
 const other=await db.selectFrom('room_stay as s').innerJoin('reservation as r','r.id','s.reservation_id').selectAll('s').select('r.mode').where('s.room_id','=',stay.room_id).where('s.id','!=',stay.id).where('s.status','!=','UNUSED').where('s.actual_check_in_at','is not',null).where(eb=>eb.or([eb('s.actual_check_out_at','is',null),eb('s.actual_check_out_at','>',at)])).execute();
 for(const s of other){
  const actual=s.mode==='ROOM_BLOCK'?true:!!await db.selectFrom('room_stay_occupant').select('id').where('room_stay_id','=',s.id).where('actual_check_in_at','is not',null).where(eb=>eb.or([eb('release_kind','is',null),eb('release_kind','!=','UNUSED')])).where(eb=>eb.or([eb('actual_check_out_at','is',null),eb('actual_check_out_at','>',at)])).executeTakeFirst();
  if(actual&&(stay.exclusive||s.exclusive||s.gender_key!==stay.gender_key))throw new ApiFailure(409,'ALLOCATION_CONFLICT',{roomId:stay.room_id,reservationId:s.reservation_id,stayId:s.id});
 }
 const ids=people.map(o=>o.id),personIds=people.map(o=>o.person_id),bedIds=people.map(o=>o.bed_id);
 if(ids.length){
  const overlaps=await db.selectFrom('room_stay_occupant').select(['id','person_id','bed_id','reservation_id','room_stay_id']).where('id','not in',ids).where('actual_check_in_at','is not',null).where(eb=>eb.or([eb('release_kind','is',null),eb('release_kind','!=','UNUSED')])).where(eb=>eb.or([eb('actual_check_out_at','is',null),eb('actual_check_out_at','>',at)])).where(eb=>eb.or([eb('person_id','in',personIds),eb('bed_id','in',bedIds)])).execute();
  if(overlaps.length)throw new ApiFailure(409,overlaps.some(o=>personIds.includes(o.person_id))?'PERSON_STAY_CONFLICT':'ALLOCATION_CONFLICT',{conflicts:overlaps});
 }
 const current=await db.selectFrom('room_stay').select('id').where('room_id','=',stay.room_id).where('status','=','IN_HOUSE').execute();
 if(!current.length&&await db.selectFrom('task').select('id').where('room_id','=',stay.room_id).where('type','=','CLEANING').where('status','in',['PENDING','IN_PROGRESS']).executeTakeFirst())throw new ApiFailure(409,'STAY_CLEANING_REQUIRED',{roomId:stay.room_id});
}
