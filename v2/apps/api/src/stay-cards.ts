import { prepareStayReasons, stayReasonDetails } from './stay-reasons.js';
import { requireRoomDeviceFence } from './card-risk.js';
import { cancelPendingRoomCheckouts } from './room-checkout.js';
import { randomUUID } from 'node:crypto';
import { sql, type Selectable } from 'kysely';
import type { KeyCardTable } from '@hms/db';
import { KeyCardsResponseSchema, ManualCardRegistrationSchema, type CardMutationInput, type ManualCardRegistration, type RecordManualCardsInput } from '@hms/contracts';
import { isStayCardReady, redactSensitiveText } from '@hms/domain';
import { ApiFailure } from './errors.js';
import { lockCardIdentities, printedCardNumber, requireCardIdentityAvailable, rethrowCardIdentityConflict } from './card-identity.js';
import { requireVersion } from './inventory-common.js';
import { dateInterval, type ReservationDatabase, type ReservationTransaction, type ReservationChange } from './reservation-common.js';
import { finishStayOperation, lockStayContext, occurrenceAt, type StayRow } from './stay-common.js';
type CardRow=Selectable<KeyCardTable>&{reservation_id:string;room_number:string;buildingName:string;valid_from:Date;valid_until:Date;issued_by_name:string|null};
export function cardDto(row:CardRow){return {id:row.id,version:row.version,reservationId:row.reservation_id,stayId:row.room_stay_id,roomId:row.room_id,roomNumber:row.room_number,buildingName:row.buildingName,lockCode:row.lock_code_snapshot,serial:row.serial??'未登记',printedCardNumber:row.printed_card_number,chipSerial:row.chip_serial,issuedBy:row.issued_by,issuedByName:row.issued_by_name===null?null:redactSensitiveText(row.issued_by_name),issuedAt:row.issued_at.toISOString(),state:row.state,source:row.source,issueKind:row.issue_kind,validFrom:row.valid_from.toISOString(),validUntil:row.valid_until.toISOString(),returnRequiredAt:row.return_required_at?.toISOString()??null,returnRequiredReason:row.return_reason,replacesCardId:row.replaces_card_id};}
export async function readCards(db:ReservationDatabase,filters:{reservationId?:string;stayId?:string;pendingReturn?:boolean}={}){
 let query=db.selectFrom('key_card as c').innerJoin('room_stay as s','s.id','c.room_stay_id').innerJoin('room as r','r.id','c.room_id').innerJoin('building as b','b.id','r.building_id').leftJoin('staff as issuer','issuer.id','c.issued_by').selectAll('c').select(['s.reservation_id','r.number as room_number','b.name as buildingName','issuer.name as issued_by_name',sql<Date>`lower(c.valid)`.as('valid_from'),sql<Date>`upper(c.valid)`.as('valid_until')]);
 if(filters.reservationId)query=query.where('s.reservation_id','=',filters.reservationId);if(filters.stayId)query=query.where('c.room_stay_id','=',filters.stayId);
 if(filters.pendingReturn)query=query.where('c.state','in',['ISSUED','LOST']).where('c.return_required_at','is not',null);
 return KeyCardsResponseSchema.parse({cards:(await query.orderBy('c.issued_at','desc').orderBy('c.id').limit(2000).execute()).map(cardDto)});
}
export async function requireStayCardReady(db:ReservationDatabase,stay:StayRow,at:Date,historical=false){
 const room=await db.selectFrom('room as r').innerJoin('building as b','b.id','r.building_id').select('b.key_mode').where('r.id','=',stay.room_id).executeTakeFirstOrThrow();
 const settings=await db.selectFrom('stay_settings').select('card_expiry_local_time').where('singleton','=',true).executeTakeFirstOrThrow();
 const cards=await db.selectFrom('key_card').select(['id','issued_at','room_stay_id','state','source',sql<Date>`lower(valid)`.as('valid_from'),sql<Date>`upper(valid)`.as('valid_until')]).where('room_stay_id','=',stay.id).execute();
 const events=historical&&cards.length?await db.selectFrom('key_card_event').select(['key_card_id','type','occurred_at']).where('key_card_id','in',cards.map(c=>c.id)).where('type','!=','PRINTED_NUMBER_RECORDED').orderBy('occurred_at','desc').orderBy('recorded_at','desc').orderBy('id','desc').execute():[];
 const facts=cards.filter(c=>c.issued_at<=at).map(c=>{
  let state=c.state;
  if(historical){const history=events.filter(e=>e.key_card_id===c.id);const last=history.find(e=>e.occurred_at<=at);const states={MANUAL_ISSUED:'ISSUED',DEVICE_ISSUED:'ISSUED',DEVICE_RECOVERED:'ISSUED',MANUAL_LOST:'LOST',MANUAL_RETURNED:'RETURNED',DEVICE_RETURNED:'RETURNED',MANUAL_REVOKED:'REVOKED',ROOM_CHECKOUT:'REVOKED'} as const;
   // A missing terminal event is not evidence that a currently ended card was usable.
   const backedCurrent=c.state==='ISSUED'||history.some(e=>e.type in states&&states[e.type as keyof typeof states]===c.state);
   if(last&&backedCurrent&&last.type in states)state=states[last.type as keyof typeof states];
  }
  return {stayId:c.room_stay_id,state,source:c.source,validFrom:c.valid_from.toISOString(),validUntil:c.valid_until.toISOString()};
 });
 if(!isStayCardReady({id:stay.id,during:dateInterval(stay.during)},room.key_mode,facts,settings.card_expiry_local_time?.slice(0,5)??null,at))throw new ApiFailure(409,'CARD_NOT_READY',{stayId:stay.id,roomId:stay.room_id});
}
/** Read-only validation is shared by move preview and the transactional registration. */
export async function validateManualCards(db:ReservationDatabase,stay:StayRow,cards:ManualCardRegistration[],at:Date){
 if(!stay.active)throw new ApiFailure(409,'STAY_STATE_CONFLICT');
 const room=await db.selectFrom('room as r').innerJoin('building as b','b.id','r.building_id').select(['r.lock_code','b.key_mode']).where('r.id','=',stay.room_id).executeTakeFirstOrThrow();
 if(room.key_mode!=='MANUAL')throw new ApiFailure(409,'CARD_MODE_UNAVAILABLE');
 const settings=await db.selectFrom('stay_settings').select('card_expiry_local_time').where('singleton','=',true).forShare().executeTakeFirstOrThrow();
 const maximum=settings.card_expiry_local_time?new Date(`${dateInterval(stay.during).to}T${settings.card_expiry_local_time.slice(0,5)}:00+08:00`):null;
 const history=await db.selectFrom('key_card').select(['id','state','issued_at']).where('room_stay_id','=',stay.id).execute();
 const printedNumbers=new Set<string>();
 for(const card of cards){
  if(!ManualCardRegistrationSchema.safeParse(card).success)throw new ApiFailure(400,'VALIDATION_ERROR');
  const number=printedCardNumber(card.printedCardNumber);
  if(printedNumbers.has(number))throw new ApiFailure(409,'CARD_IDENTITY_CONFLICT');printedNumbers.add(number);
  await requireCardIdentityAvailable(db,{printedCardNumber:number});
  if(card.replacesCardId&&!history.some(c=>c.id===card.replacesCardId))throw new ApiFailure(409,'CARD_ISSUE_KIND_INVALID');
  if(maximum&&Date.parse(card.validUntil)>maximum.valueOf())throw new ApiFailure(409,'CARD_VALIDITY_INVALID',{maxValidUntil:maximum.toISOString(),remedy:'请先在必达软件中把卡的有效期改到允许的截止时刻，再如实登记；系统不会替您缩短实体卡的有效期。'});
  if(Date.parse(card.validUntil)<=at.valueOf())throw new ApiFailure(409,'CARD_VALIDITY_INVALID');
 }
 return room;
}
export async function insertManualCards(db:ReservationTransaction,stay:StayRow,actor:string,cards:ManualCardRegistration[],at:Date):Promise<string[]>{
 await requireRoomDeviceFence(db,[stay.room_id]);await cancelPendingRoomCheckouts(db,[stay.room_id]);
 await lockCardIdentities(db,{printedCardNumbers:cards.map(card=>card.printedCardNumber)});
 const room=await validateManualCards(db,stay,cards,at);const ids:string[]=[];
 for(const card of cards){
  const id=randomUUID(),number=printedCardNumber(card.printedCardNumber);
  try{await db.insertInto('key_card').values({id,room_stay_id:stay.id,room_id:stay.room_id,lock_code_snapshot:room.lock_code,valid:`[${card.validFrom},${card.validUntil})`,issue_kind:card.issueKind,source:'MANUAL',printed_card_number:number,issued_by:actor,issued_at:at,replaces_card_id:card.replacesCardId}).execute();}catch(error){rethrowCardIdentityConflict(error);}
  await db.insertInto('key_card_event').values({id:randomUUID(),key_card_id:id,type:'MANUAL_ISSUED',actor_id:actor,occurred_at:at,details:{...stayReasonDetails(db,actor),confirmedPrepared:true,printedCardNumber:number,issueKind:card.issueKind,replacesCardId:card.replacesCardId}}).execute();ids.push(id);
 }
 return ids;
}
export async function recordManualCards(db:ReservationTransaction,reservationId:string,stayId:string,actor:string,input:RecordManualCardsInput,now=new Date()):Promise<ReservationChange>{
 const context=await lockStayContext(db,reservationId,input.expectedVersion);const stay=context.stays.find(s=>s.id===stayId);if(!stay)throw new ApiFailure(404,'NOT_FOUND');requireVersion(stay.version,input.expectedStayVersion);const at=occurrenceAt(input.occurrence,now);
 prepareStayReasons(db,actor,input);await insertManualCards(db,stay,actor,input.cards,at);await db.updateTable('room_stay').set({version:sql<number>`version+1`,updated_at:now}).where('id','=',stayId).execute();
 return finishStayOperation(db,reservationId,'MANUAL_CARDS_RECORDED',actor,at,[stayId],[],[],input.occurrence.kind==='BACKFILL'?input.occurrence.reason:null);
}
export async function mutateCard(db:ReservationTransaction,cardId:string,actor:string,action:'RETURN'|'VOID'|'LOST',input:CardMutationInput,now=new Date()):Promise<ReservationChange>{
 const before=await db.selectFrom('key_card as c').innerJoin('room_stay as s','s.id','c.room_stay_id').innerJoin('reservation as r','r.id','s.reservation_id').select(['r.id as reservation_id','r.version']).where('c.id','=',cardId).executeTakeFirst();if(!before)throw new ApiFailure(404,'NOT_FOUND');await lockStayContext(db,before.reservation_id,before.version);
 const card=await db.selectFrom('key_card').selectAll().where('id','=',cardId).forUpdate().executeTakeFirstOrThrow();requireVersion(card.version,input.expectedVersion);const at=occurrenceAt(input.occurrence,now);
 const lastEvent=await db.selectFrom('key_card_event').select('occurred_at').where('key_card_id','=',cardId).where('type','!=','PRINTED_NUMBER_RECORDED').orderBy('occurred_at','desc').limit(1).executeTakeFirst();
 if(lastEvent&&at<lastEvent.occurred_at)throw new ApiFailure(409,'STAY_OCCURRENCE_INVALID');
 if(at<card.issued_at||!['ISSUED','LOST'].includes(card.state)||(action==='LOST'&&card.state!=='ISSUED'))throw new ApiFailure(409,'STAY_STATE_CONFLICT');
 if((action==='RETURN'&&(!('confirmedReturned'in input)||input.confirmedReturned!==true))||(action==='VOID'&&(!('confirmedVoided'in input)||input.confirmedVoided!==true))||((action==='VOID'||action==='LOST')&&(!('reason'in input)||!input.reason.trim())))throw new ApiFailure(400,'VALIDATION_ERROR');
 prepareStayReasons(db,actor,input);
 const state=action==='RETURN'?'RETURNED':action==='VOID'?'REVOKED':'LOST';await db.updateTable('key_card').set({state,version:sql<number>`version+1`,updated_at:now}).where('id','=',cardId).execute();
 await db.insertInto('key_card_event').values({id:randomUUID(),key_card_id:cardId,type:`MANUAL_${state}`,actor_id:actor,occurred_at:at,details:{...stayReasonDetails(db,actor),confirmation:action}}).execute();
 return finishStayOperation(db,before.reservation_id,`CARD_${state}`,actor,at,[card.room_stay_id],[],[],'reason'in input?input.reason:null);
}
