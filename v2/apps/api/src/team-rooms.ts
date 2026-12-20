import { prepareStayReasons, stayReasonDetails } from './stay-reasons.js';
import { cancelPendingRoomCheckouts } from './room-checkout.js';
import { buildCardRiskSnapshot, cardRiskIntent, requireCardRiskConfirmation } from './card-risk.js';
import { randomUUID } from 'node:crypto';
import { TeamRoomAddResponseSchema, type TeamRoomAdd, type TeamRoomRemove, type TeamAllocationRecommendation, type TeamRoomRecommendation } from '@hms/contracts';
import { validateAdditionalTeamRooms, recommendTeamAllocation, recommendTeamRooms } from '@hms/domain';
import { ApiFailure } from './errors.js';
import { asJson, requireVersion } from './inventory-common.js';
import { allocationContext } from './reservation-allocation.js';
import { pgRange, type ReservationDatabase, type ReservationTransaction, type ReservationChange } from './reservation-common.js';
import { lockReservation, requireCardsReturned } from './reservation-locks.js';
import { reservationView } from './reservation-read.js';
import { checkOutStays, markUnusedStay } from './stay-operations.js';
import { appendStayEvent, occurrenceAt } from './stay-common.js';

async function requireTeam(db:ReservationDatabase,id:string,expectedVersion:number,mode:'PERSON'|'ROOM_BLOCK') {
 const reservation=await db.selectFrom('reservation').selectAll().where('id','=',id).executeTakeFirst();
 if(!reservation)throw new ApiFailure(404,'NOT_FOUND');
 requireVersion(reservation.version,expectedVersion);
 // Historical TEAM orders need no fabricated team metadata; ordinary ROOM_BLOCK orders remain ordinary.
 if(reservation.source!=='TEAM'||reservation.mode!==mode)throw new ApiFailure(409,'RESERVATION_STATE_CONFLICT');
 return reservation;
}
export async function teamRoomAddPreview(db:ReservationDatabase,id:string,input:TeamRoomAdd) {
 await requireTeam(db,id,input.expectedVersion,'ROOM_BLOCK');
 const result=validateAdditionalTeamRooms(await allocationContext(db,id,input.placements.map(p=>p.roomId)),input.placements);
 result.warnings=(await reservationView(db,id)).reservation.warnings;
 if(result.allowed)result.cardRisk=await buildCardRiskSnapshot(db,'TEAM_ADD',{id,...cardRiskIntent(input)},result.placements.map(p=>({roomId:p.roomId,during:p.during})));
 return result;
}
export async function teamAllocationRecommendation(db:ReservationDatabase,id:string,input:TeamAllocationRecommendation) {
 await requireTeam(db,id,input.expectedVersion,'PERSON');
 const result=recommendTeamAllocation(await allocationContext(db,id),input);
 result.warnings=(await reservationView(db,id)).reservation.warnings;return result;
}
export async function teamRoomRecommendation(db:ReservationDatabase,id:string,input:TeamRoomRecommendation) {
 await requireTeam(db,id,input.expectedVersion,'ROOM_BLOCK');
 const result=recommendTeamRooms(await allocationContext(db,id),input);
 result.warnings=(await reservationView(db,id)).reservation.warnings;return result;
}
export async function addTeamRooms(db:ReservationTransaction,id:string,actorId:string,input:TeamRoomAdd):Promise<ReservationChange> {
 // Existing DB parent triggers touch all room rows. Lock their union in UUID order before the
 // reservation to avoid a new-room -> reservation -> old-room reversal with check-in/checkout.
 // Availability validation and DML below affect only the newly requested rooms.
 const reservation=await lockReservation(db,id,input.expectedVersion,input.placements.map(p=>p.roomId));
 await requireTeam(db,id,input.expectedVersion,'ROOM_BLOCK');
 const result=validateAdditionalTeamRooms(await allocationContext(db,id,input.placements.map(p=>p.roomId)),input.placements);
 if(!result.allowed)throw new ApiFailure(409,result.issues[0]?.code??'ALLOCATION_CONFLICT',{issues:result.issues});
 const cardRiskConfirmation=await requireCardRiskConfirmation(db,'TEAM_ADD',{id,...cardRiskIntent(input)},result.placements.map(p=>({roomId:p.roomId,during:p.during})),input.cardRiskConfirmation);
 await cancelPendingRoomCheckouts(db,result.placements.map(p=>p.roomId));
 const addedStayIds:string[]=[];
 for(const placement of result.placements){
  const stayId=randomUUID(),during=pgRange(placement.during);addedStayIds.push(stayId);
  await db.insertInto('room_stay').values({id:stayId,reservation_id:id,room_id:placement.roomId,during,exclusive:true,gender_key:placement.gender}).execute();
  await db.insertInto('bed_hold').values(placement.heldBedIds.map(bedId=>({id:randomUUID(),room_stay_id:stayId,room_id:placement.roomId,bed_id:bedId,during,active:true}))).execute();
  await db.insertInto('stay_event').values({id:randomUUID(),room_stay_id:stayId,type:'TEAM_ROOM_ADDED',actor_id:actorId,details:{mode:'ROOM_BLOCK',gender:placement.gender}}).execute();
 }
 await db.updateTable('reservation').set({version:reservation.version+1,updated_at:new Date()}).where('id','=',id).execute();
 await db.insertInto('reservation_event').values({id:randomUUID(),reservation_id:id,type:'TEAM_ROOMS_ADDED',actor_id:actorId,details:{addedStayIds}}).execute();
 const body=TeamRoomAddResponseSchema.parse({...await reservationView(db,id),addedStayIds});
 return {status:200,body:asJson(body),entityType:'reservation',entityId:id,audit:{version:reservation.version+1,addedStayIds,...(cardRiskConfirmation?{cardRiskConfirmation}:{})}};
}
export async function removeTeamRoom(db:ReservationTransaction,id:string,stayId:string,actorId:string,input:TeamRoomRemove):Promise<ReservationChange> {
 await lockReservation(db,id,input.expectedVersion);
 await requireTeam(db,id,input.expectedVersion,'ROOM_BLOCK');
 const stay=await db.selectFrom('room_stay').selectAll().where('id','=',stayId).where('reservation_id','=',id).forUpdate().executeTakeFirst();
 if(!stay)throw new ApiFailure(404,'NOT_FOUND');requireVersion(stay.version,input.expectedStayVersion);
 if(input.kind==='UNUSED'?(stay.status!=='RESERVED'||stay.actual_check_in_at!==null):(stay.status!=='IN_HOUSE'||stay.actual_check_in_at===null))throw new ApiFailure(409,'STAY_STATE_CONFLICT');
 // TEAM-05 is stricter than ordinary checkout, which intentionally allows pending card return.
 await requireCardsReturned(db,[stayId]);
 prepareStayReasons(db,actorId,input);
 const result=input.kind==='UNUSED'
  ?await markUnusedStay(db,id,stayId,actorId,input)
  :await checkOutStays(db,id,actorId,{expectedVersion:input.expectedVersion,occurrence:input.occurrence,...(input.deviceCheckouts?{deviceCheckouts:input.deviceCheckouts}:{}),selections:[{scope:'ROOM',stayId,expectedStayVersion:input.expectedStayVersion,returnCardIds:[],capacityDisposition:'RELEASE'}]});
 await appendStayEvent(db,stayId,'TEAM_ROOM_REMOVED',actorId,occurrenceAt(input.occurrence),{kind:input.kind,...stayReasonDetails(db,actorId)});
 return {...result,audit:asJson({kind:input.kind,stayId,...stayReasonDetails(db,actorId),expectedVersion:input.expectedVersion})};
}
