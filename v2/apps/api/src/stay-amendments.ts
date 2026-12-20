import { getStayPersonalData, prepareStayReasons, protectedStayReasonText, stayReasonDetails } from './stay-reasons.js';
import { resolveDeviceMoveInput } from './device-move-reasons.js';
import { readyDeviceMove, consumeDeviceMove } from './device-move.js';
import { afterActualDeparture, cancelPendingRoomCheckouts } from './room-checkout.js';
import { buildCardRiskSnapshot, cardRiskIntent, confirmCardRiskSnapshot, withCardRiskAudit } from './card-risk.js';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { z } from 'zod';
import { errorMessages, type ExtendStaySchema, type MoveStaySchema, type StayIssue, type CardRiskSnapshot } from '@hms/contracts';
import { businessDateAt, isStayCardReady } from '@hms/domain';
import { ApiFailure } from './errors.js';
import { asJson, requireVersion } from './inventory-common.js';
import { dateInterval, pgRange, type ReservationTransaction, type ReservationChange } from './reservation-common.js';
import { requireCardsReturned, requireLedgerClearance, withRoomClearance } from './reservation-locks.js';
import { actualOpen, appendStayEvent, cleaningForDeparture, closedRange, finishStayOperation, lockStayContext, occurrenceAt, stayClock, requireActualSpace, selectStay, syncStayHolds, type StayRow, type OccupantRow } from './stay-common.js';
import { insertManualCards, requireStayCardReady, validateManualCards } from './stay-cards.js';
type ExtendInput=z.infer<typeof ExtendStaySchema>;type MoveInput=z.infer<typeof MoveStaySchema>;
async function plannedRoom(db:ReservationTransaction,roomId:string,during:{from:string;to:string},gender:string,exclusive:boolean,people:OccupantRow[],excludedStayId:string|null,requiredBeds?:string[]){
 const room=await db.selectFrom('room as r').innerJoin('building as b','b.id','r.building_id').innerJoin('floor as f','f.id','r.floor_id').leftJoin('room_type as t','t.id','r.room_type_id').selectAll('r').select(['b.key_mode','b.archived_at as building_archived','f.archived_at as floor_archived','t.archived_at as type_archived','t.gender_policy as type_gender']).where('r.id','=',roomId).executeTakeFirst();
 if(!room||room.kind!=='GUEST'||room.archived_at||room.building_archived||room.floor_archived||room.type_archived)throw new ApiFailure(409,'ROOM_NOT_AVAILABLE',{roomId});
 const policy=room.gender_policy??room.type_gender??'ANY';if(policy!=='ANY'&&policy!==gender)throw new ApiFailure(409,'ALLOCATION_GENDER',{roomId});
 const range=pgRange(during);if(during.from>=during.to)throw new ApiFailure(409,'DATE_OUTSIDE_RESERVATION');
 const closure=await db.selectFrom('room_closure').select(['id','during']).where('room_id','=',roomId).where('active','=',true).where(sql<boolean>`during && ${range}::daterange`).executeTakeFirst();if(closure)throw new ApiFailure(409,'ALLOCATION_CLOSED',{roomId,during:dateInterval(closure.during)});
 let stayQuery=db.selectFrom('room_stay as s').innerJoin('reservation as r','r.id','s.reservation_id').select(['s.id','s.exclusive','s.gender_key','s.reservation_id','r.reference','s.during']).where('s.room_id','=',roomId).where('s.active','=',true).where(sql<boolean>`s.during && ${range}::daterange`);
 if(excludedStayId)stayQuery=stayQuery.where('s.id','!=',excludedStayId);const others=await stayQuery.execute();
 const conflict=others.find(s=>exclusive||s.exclusive||s.gender_key!==gender);if(conflict)throw new ApiFailure(409,conflict.gender_key!==gender?'ALLOCATION_GENDER':'ALLOCATION_CONFLICT',{roomId,conflictingStayId:conflict.id,reservationId:conflict.reservation_id,reservationReference:conflict.reference,during:dateInterval(conflict.during)});
 const beds=await db.selectFrom('bed').select('id').where('room_id','=',roomId).where('active','=',true).orderBy('created_at').orderBy('id').execute();
 let holdQuery=db.selectFrom('bed_hold as h').innerJoin('room_stay as s','s.id','h.room_stay_id').innerJoin('reservation as r','r.id','s.reservation_id').select(['h.bed_id','h.room_stay_id','h.during','s.reservation_id','r.reference']).where('h.room_id','=',roomId).where('h.active','=',true).where(sql<boolean>`h.during && ${range}::daterange`);if(excludedStayId)holdQuery=holdQuery.where('h.room_stay_id','!=',excludedStayId);
 const held=await holdQuery.execute();
 const overlaps=(a:{from:string;to:string},b:{from:string;to:string})=>a.from<b.to&&b.from<a.to;
 const conflictsFor=(bedId:string,period:{from:string;to:string})=>held.filter(h=>h.bed_id===bedId&&overlaps(dateInterval(h.during),period));
 const capacityFailure=(conflicts:typeof held):never=>{throw new ApiFailure(409,'ALLOCATION_CAPACITY',{roomId,during,conflicts:conflicts.map(h=>({conflictingStayId:h.room_stay_id,reservationId:h.reservation_id,reservationReference:h.reference,during:dateInterval(h.during)}))});};
 const assignedBeds=new Map<string,string>();
 if(!beds.length||people.length>beds.length)capacityFailure(held);
 if(exclusive){if(held.length)capacityFailure(held);for(const [i,o] of people.entries())assignedBeds.set(o.id,beds[i]!.id);}
 else if(requiredBeds){
  for(const o of people){const collisions=conflictsFor(o.bed_id,dateInterval(o.during));if(!beds.some(b=>b.id===o.bed_id)||collisions.length)capacityFailure(collisions);assignedBeds.set(o.id,o.bed_id);}
 }else{
  // All moved occupants begin together; placing the longest stays first preserves beds for shorter stays.
  const longestFirst=[...people].sort((a,b)=>dateInterval(b.during).to.localeCompare(dateInterval(a.during).to)||a.id.localeCompare(b.id));
  for(const o of longestFirst){const period=dateInterval(o.during);const bed=beds.find(b=>![...assignedBeds.values()].includes(b.id)&&!conflictsFor(b.id,period).length);if(!bed)capacityFailure(held.filter(h=>overlaps(dateInterval(h.during),period)));assignedBeds.set(o.id,bed!.id);}
 }
 const personIds=people.map(o=>o.person_id),occupantIds=people.map(o=>o.id);
 if(personIds.length){
  const candidates=await db.selectFrom('person_hold as h').innerJoin('room_stay_occupant as o','o.id','h.occupant_id').innerJoin('reservation as r','r.id','o.reservation_id').select(['o.room_stay_id','o.reservation_id','r.reference','h.during','h.person_id']).where('h.person_id','in',personIds).where('h.occupant_id','not in',occupantIds).where('h.active','=',true).where(sql<boolean>`h.during && ${range}::daterange`).execute();
  const conflicts=candidates.filter(c=>people.some(o=>o.person_id===c.person_id&&overlaps(dateInterval(o.during),dateInterval(c.during))));
  if(conflicts.length)throw new ApiFailure(409,'PERSON_STAY_CONFLICT',{conflicts:conflicts.map(c=>({conflictingStayId:c.room_stay_id,reservationId:c.reservation_id,reservationReference:c.reference,during:dateInterval(c.during)}))});
 }
 return {room,beds:people.length?people.map(o=>assignedBeds.get(o.id)!):beds.map(b=>b.id)};
}
async function extensionContext(db:ReservationTransaction,id:string,stayId:string,input:ExtendInput,now?:Date){
 const context=await lockStayContext(db,id,input.expectedVersion);now=await stayClock(db,now);const at=occurrenceAt(input.occurrence,now);const stay=context.stays.find(s=>s.id===stayId);if(!stay)throw new ApiFailure(404,'NOT_FOUND');requireVersion(stay.version,input.expectedStayVersion);
 if(!stay.active||context.reservation.status==='CANCELLED')throw new ApiFailure(409,'STAY_STATE_CONFLICT');
 const during=dateInterval(stay.during);if(input.newTo<=during.to||input.newTo<=businessDateAt(at))throw new ApiFailure(409,'DATE_OUTSIDE_RESERVATION');
 if(stay.status==='RESERVED')await requireCardsReturned(db,[stayId]);
 const people=context.occupants.filter(o=>o.room_stay_id===stayId&&o.active);const held=await db.selectFrom('bed_hold').select('bed_id').where('room_stay_id','=',stayId).where('active','=',true).execute();
 await plannedRoom(db,stay.room_id,{from:during.from,to:input.newTo},stay.gender_key,stay.exclusive,people.map(o=>({...o,during:pgRange({from:dateInterval(o.during).from,to:input.newTo})})),stayId,held.map(h=>h.bed_id));return {...context,stay,people,at,during,now};
}
/** Read-only claim-time checks. Caller holds all source-order and target room locks. */
export async function validatePreparedMoveSpace(db:ReservationTransaction,reservationId:string,stayId:string,input:MoveInput,at:Date){
 const reservation=await db.selectFrom('reservation').select('mode').where('id','=',reservationId).executeTakeFirstOrThrow();
 const stay=await db.selectFrom('room_stay').selectAll().where('id','=',stayId).executeTakeFirstOrThrow();
 const eligible=await db.selectFrom('room_stay_occupant').selectAll().where('room_stay_id','=',stayId).where('active','=',true).where('actual_check_in_at','is not',null).where('actual_check_out_at','is',null).execute();
 const people=input.scope==='ROOM'?eligible:eligible.filter(o=>input.occupantIds.includes(o.id));
 if(input.scope==='PEOPLE'&&people.length!==input.occupantIds.length)throw new ApiFailure(409,'COMMAND_TARGET_CHANGED');
 const day=businessDateAt(at),during={from:day,to:reservation.mode==='ROOM_BLOCK'?dateInterval(stay.during).to:people.map(o=>dateInterval(o.during).to).sort().at(-1)!};
 if(!during.to||people.some(o=>dateInterval(o.during).to<=day))throw new ApiFailure(409,'DATE_OUTSIDE_RESERVATION');
 const moving=people.map(o=>({...o,during:pgRange({from:day,to:dateInterval(o.during).to})}));
 const target=await plannedRoom(db,input.targetRoomId,during,stay.gender_key,input.allocationMode==='EXCLUSIVE',moving,null);
 const targetStay:StayRow={...stay,id:input.targetStayId,room_id:input.targetRoomId,during:pgRange(during),original_during:pgRange(during),previous_stay_id:stay.id,status:'RESERVED',active:true,exclusive:input.allocationMode==='EXCLUSIVE',actual_check_in_at:null,actual_check_out_at:null,release_kind:null,release_reason:null,capacity_retained:false,capacity_retention_event_id:null,empty_on:null};
 await requireActualSpace(db,targetStay,moving.map((o,i)=>({...o,room_id:input.targetRoomId,bed_id:target.beds[i]!})),at);
}
export async function moveContext(db:ReservationTransaction,id:string,stayId:string,input:MoveInput,now?:Date,options:{preparing?:boolean;actorId?:string}={}){
 const context=await lockStayContext(db,id,input.expectedVersion,[input.targetRoomId]);now=await stayClock(db,now);const at=occurrenceAt(input.occurrence,now);const selection=input.scope==='ROOM'?{scope:'ROOM' as const,stayId,expectedStayVersion:input.expectedStayVersion}:{scope:'PEOPLE' as const,stayId,expectedStayVersion:input.expectedStayVersion,occupantIds:input.occupantIds};
 const {stay,occupants}=selectStay(context,selection,'MOVE');if(input.targetRoomId===stay.room_id||input.targetStayId===stay.id)throw new ApiFailure(409,'STAY_SELECTION_INVALID');
 const cleared = await requireLedgerClearance(db, [stayId], input.confirmRoomCardsCleared ? [stayId] : []);
 if(context.reservation.mode==='ROOM_BLOCK'&&input.allocationMode!=='EXCLUSIVE')throw new ApiFailure(409,'STAY_SELECTION_INVALID');
 if((stay.actual_check_in_at&&at<stay.actual_check_in_at)||occupants.some(o=>!o.actual_check_in_at||at<o.actual_check_in_at))throw new ApiFailure(409,'STAY_OCCURRENCE_INVALID');
 const day=businessDateAt(at);const moving=occupants.map(o=>({...o,during:pgRange({from:day,to:dateInterval(o.during).to})}));if(occupants.some(o=>dateInterval(o.during).to<=day))throw new ApiFailure(409,'DATE_OUTSIDE_RESERVATION');
 const during={from:day,to:context.reservation.mode==='PERSON'?occupants.map(o=>dateInterval(o.during).to).sort().at(-1)!:dateInterval(stay.during).to};const target=await plannedRoom(db,input.targetRoomId,during,stay.gender_key,input.allocationMode==='EXCLUSIVE',moving,null);requireVersion(target.room.version,input.targetRoomVersion);
 if(await db.selectFrom('room_stay').select('id').where('id','=',input.targetStayId).executeTakeFirst())throw new ApiFailure(409,'STAY_STATE_CONFLICT');
 const targetStay:StayRow={...stay,id:input.targetStayId,room_id:input.targetRoomId,during:pgRange(during),original_during:pgRange(during),status:'RESERVED',active:true,exclusive:input.allocationMode==='EXCLUSIVE',actual_check_in_at:null,actual_check_out_at:null,previous_stay_id:stay.id,release_kind:null,release_reason:null,capacity_retained:false,capacity_retention_event_id:null,empty_on:null};
 const targetPeople=moving.map((o,i)=>({...o,room_id:input.targetRoomId,bed_id:target.beds[i]!}));await requireActualSpace(db,targetStay,targetPeople,at);
 const settings=await db.selectFrom('stay_settings').select('card_expiry_local_time').where('singleton','=',true).executeTakeFirstOrThrow();
 if(input.targetManualCards.length)await validateManualCards(db,targetStay,input.targetManualCards,at);
 const deviceReady=!options.preparing&&input.devicePreparationId?await readyDeviceMove(db,options.actorId??'',input.devicePreparationId,id,stayId,input,at):null;
 const cards=input.targetManualCards.map(c=>({stayId:input.targetStayId,state:'ISSUED' as const,source:'MANUAL' as const,validFrom:c.validFrom,validUntil:c.validUntil}));
 if(!options.preparing&&!deviceReady&&!isStayCardReady({id:targetStay.id,during},target.room.key_mode,cards,settings.card_expiry_local_time?.slice(0,5)??null,at))throw new ApiFailure(409,'CARD_NOT_READY',{roomId:input.targetRoomId});
 const cardRisk=options.preparing?null:await buildCardRiskSnapshot(db,'MOVE',{id,stayId,...cardRiskIntent(input)},[{roomId:input.targetRoomId,during,normalStayId:input.targetStayId,actualFrom:at}],deviceReady?.physicalExclusions);
 return {...context,cleared,stay,movingOccupants:occupants,targetStay,targetPeople,at,during,now,cardRisk,deviceReady};
}
export async function previewStayAmendment(db:ReservationTransaction,id:string,stayId:string,input:ExtendInput|MoveInput,kind:'EXTEND'|'MOVE',now?:Date,actorId?:string):Promise<ReservationChange>{
 if(kind==='MOVE'&&(input as MoveInput).devicePreparationId){if(!actorId)throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');input=await resolveDeviceMoveInput(db,actorId,id,stayId,input as MoveInput,getStayPersonalData(db,actorId));}
 let ids:string[]=[];const issues:StayIssue[]=[];let cardRisk:CardRiskSnapshot|null=null;
 try{const context=kind==='EXTEND'?await extensionContext(db,id,stayId,input as ExtendInput,now):await moveContext(db,id,stayId,input as MoveInput,now,{...(actorId?{actorId}:{})});ids=('people'in context?context.people:context.movingOccupants).map(o=>o.id);if('cardRisk'in context)cardRisk=context.cardRisk;}
 catch(error){if(!(error instanceof ApiFailure)||error.status>=500||error.status===404||error.code==='STALE_VERSION'||(error.code==='CARD_RETURN_REQUIRED'&&error.details?.['batches']))throw error;const details=error.details??{};const conflicts=Array.isArray(details['conflicts'])&&details['conflicts'].length?details['conflicts']:[details];for(const conflict of conflicts){if(typeof conflict!=='object'||conflict===null)continue;const fact=conflict as Record<string,unknown>;issues.push({code:error.code,message:errorMessages[error.code],stayId,roomId:typeof details['roomId']==='string'?details['roomId']:null,occupantIds:[],conflictingStayId:typeof fact['conflictingStayId']==='string'?fact['conflictingStayId']:null,reservationId:typeof fact['reservationId']==='string'?fact['reservationId']:null,reservationReference:typeof fact['reservationReference']==='string'?fact['reservationReference']:null,during:typeof fact['during']==='object'&&fact['during']!==null?fact['during'] as {from:string;to:string}:null});}}
 return {status:200,body:asJson({allowed:issues.length===0,issues,affectedStayIds:[stayId],affectedOccupantIds:ids,cardRisk}),entityType:'reservation',entityId:id,audit:{kind,allowed:issues.length===0},notify:false};
}
export async function extendStay(db:ReservationTransaction,id:string,stayId:string,actor:string,input:ExtendInput,now?:Date):Promise<ReservationChange>{
 const context=await extensionContext(db,id,stayId,input,now);now=context.now;const {stay,people,at,during}=context;
 prepareStayReasons(db,actor,input);
 const outer=dateInterval(context.reservation.during);if(input.newTo>outer.to)await db.updateTable('reservation').set({during:pgRange({from:outer.from,to:input.newTo})}).where('id','=',id).execute();
 for(const o of people){const member=context.members.find(m=>m.id===o.member_id)!;const original=dateInterval(member.during);if(original.to<input.newTo)await db.updateTable('reservation_member').set({during:pgRange({from:original.from,to:input.newTo}),version:sql<number>`version+1`,updated_at:now}).where('id','=',member.id).execute();const old=dateInterval(o.during);await db.updateTable('room_stay_occupant').set({during:pgRange({from:old.from,to:input.newTo}),version:sql<number>`version+1`,updated_at:now}).where('id','=',o.id).execute();}
 await db.updateTable('room_stay').set({during:pgRange({from:during.from,to:input.newTo}),version:sql<number>`version+1`,updated_at:now}).where('id','=',stayId).execute();await syncStayHolds(db,stayId);
 const cards=await db.selectFrom('key_card').select('id').where('room_stay_id','=',stayId).where('state','in',['ISSUED','LOST']).execute();if(cards.length)await db.updateTable('key_card').set({return_required_at:at,return_reason:'EXTEND',version:sql<number>`version+1`,updated_at:now}).where('id','in',cards.map(c=>c.id)).execute();
 await appendStayEvent(db,stayId,'EXTENDED',actor,at,{before:during,after:{from:during.from,to:input.newTo},...stayReasonDetails(db,actor)});
 return finishStayOperation(db,id,'STAY_EXTENDED',actor,at,[stay.id],people.map(o=>o.id),[],input.reason);
}
export async function moveStay(db:ReservationTransaction,id:string,stayId:string,actor:string,input:MoveInput,now?:Date):Promise<ReservationChange>{
 if(input.devicePreparationId)input=await resolveDeviceMoveInput(db,actor,id,stayId,input,getStayPersonalData(db,actor));
 const context=await moveContext(db,id,stayId,input,now,{actorId:actor});now=context.now;const {stay,movingOccupants:occupants,targetStay,targetPeople,at,during}=context;const day=businessDateAt(at);
 prepareStayReasons(db,actor,input,{resolvedInput:!!input.devicePreparationId});
 const risk=confirmCardRiskSnapshot(context.cardRisk,input.cardRiskConfirmation);
 if(input.occurrence.kind==='NOW')await cancelPendingRoomCheckouts(db,[targetStay.room_id]);
 const departures:{roomId:string;eventId:string}[]=[];
 const selected=new Set(occupants.map(o=>o.id));const remaining=context.occupants.filter(o=>o.room_stay_id===stayId&&o.active&&!selected.has(o.id));
 for(const o of occupants){await db.updateTable('room_stay_occupant').set({active:false,actual_check_out_at:at,...closedRange(o.during,day),release_kind:'MOVED',release_reason:protectedStayReasonText,version:sql<number>`version+1`,updated_at:now}).where('id','=',o.id).execute();const eventId=await appendStayEvent(db,stayId,'MOVED',actor,at,{targetStayId:targetStay.id,...stayReasonDetails(db,actor),plannedDuring:dateInterval(o.during)},o.id);await cleaningForDeparture(db,stay,eventId,o.id,actor,at);departures.push({roomId:stay.room_id,eventId});}
 if(context.reservation.mode==='ROOM_BLOCK'){const eventId=await appendStayEvent(db,stayId,'MOVED',actor,at,{targetStayId:targetStay.id,...stayReasonDetails(db,actor)});await cleaningForDeparture(db,stay,eventId,null,actor,at);departures.push({roomId:stay.room_id,eventId});}
 const stillActual=remaining.some(actualOpen);const latestDeparture=context.occupants.filter(o=>o.room_stay_id===stayId).reduce((latest,o)=>o.actual_check_out_at&&o.actual_check_out_at>latest?o.actual_check_out_at:latest,at);
 await db.updateTable('room_stay').set({status:remaining.length?(stillActual?'IN_HOUSE':'RESERVED'):'MOVED',actual_check_out_at:stillActual?null:latestDeparture,...(!remaining.length?{...closedRange(stay.during,businessDateAt(latestDeparture)),release_kind:'MOVED' as const,release_reason:protectedStayReasonText}:{}),version:sql<number>`version+1`,updated_at:now}).where('id','=',stayId).execute();await syncStayHolds(db,stayId);
 await db.insertInto('room_stay').values({id:targetStay.id,reservation_id:id,room_id:targetStay.room_id,during:pgRange(during),exclusive:targetStay.exclusive,gender_key:stay.gender_key,previous_stay_id:stay.id}).execute();
 for(const o of targetPeople)await db.insertInto('room_stay_occupant').values({id:randomUUID(),room_stay_id:targetStay.id,reservation_id:id,room_id:targetStay.room_id,member_id:o.member_id,person_id:o.person_id,bed_id:o.bed_id,during:o.during,previous_occupant_id:o.id}).execute();
 if(context.deviceReady)await consumeDeviceMove(db,context.deviceReady,at);
 if(input.targetManualCards.length)await insertManualCards(db,targetStay,actor,input.targetManualCards,at);await requireStayCardReady(db,targetStay,at);
 await db.updateTable('room_stay').set({status:'IN_HOUSE',actual_check_in_at:at}).where('id','=',targetStay.id).execute();await db.updateTable('room_stay_occupant').set({actual_check_in_at:at}).where('room_stay_id','=',targetStay.id).execute();await syncStayHolds(db,targetStay.id);
 await appendStayEvent(db,targetStay.id,'CHECKED_IN',actor,at,{previousStayId:stayId,...stayReasonDetails(db,actor)});
 await db.updateTable('key_card').set({return_required_at:at,return_reason:'MOVE',version:sql<number>`version+1`,updated_at:now}).where('room_stay_id','=',stayId).where('state','in',['ISSUED','LOST']).execute();
 await afterActualDeparture(db,{departures,actorId:actor,occurrenceKind:input.occurrence.kind,...(input.deviceCheckouts?{deviceCheckouts:input.deviceCheckouts}:{})});
 return withRoomClearance(withCardRiskAudit(await finishStayOperation(db,id,'STAY_MOVED',actor,at,[stayId,targetStay.id],occupants.map(o=>o.id),[targetStay.id],input.reason),risk), context.cleared);
}
