import { DepartureDevicePreviewResponseSchema, type DepartureDevicePreviewRequest } from '@hms/contracts';
import { redactSensitiveText } from '@hms/domain';
import type { Kysely } from 'kysely';
import type { Database } from '@hms/db';
import { ApiFailure } from './errors.js';
import { requireVersion } from './inventory-common.js';
import { occurrenceAt, selectStay, stayClock } from './stay-common.js';
import { roomCheckoutImpact, roomsWithActualOccupants } from './room-checkout.js';

/** Advisory only: commit still holds room locks and reevaluates actual departures. */
export async function previewDepartureDevices(db:Kysely<Database>,reservationId:string,input:DepartureDevicePreviewRequest){
 return db.transaction().setIsolationLevel('repeatable read').execute(async tx=>{
  const reservation=await tx.selectFrom('reservation').selectAll().where('id','=',reservationId).executeTakeFirst();
  if(!reservation)throw new ApiFailure(404,'NOT_FOUND');requireVersion(reservation.version,input.expectedVersion);
  const stays=await tx.selectFrom('room_stay').selectAll().where('reservation_id','=',reservationId).execute();
  const occupants=await tx.selectFrom('room_stay_occupant').selectAll().where('reservation_id','=',reservationId).execute();
  const context={reservation,stays,occupants,members:[]},at=occurrenceAt(input.occurrence,await stayClock(tx));
  const selected=input.selections.map(selection=>selectStay(context,selection,input.operation));
  for(const {stay,occupants:people} of selected){
   if((reservation.mode==='ROOM_BLOCK'&&(!stay.actual_check_in_at||stay.actual_check_in_at>at))||people.some(person=>!person.actual_check_in_at||person.actual_check_in_at>at))throw new ApiFailure(409,'STAY_OCCURRENCE_INVALID');
  }
  if(input.occurrence.kind==='BACKFILL')return DepartureDevicePreviewResponseSchema.parse({rooms:[]});
  // A retained empty capacity release has no actual departure and must not suggest hardware.
  const leaving=selected.filter(row=>reservation.mode==='ROOM_BLOCK'||row.occupants.length>0);
  const roomIds=[...new Set(leaving.map(row=>row.stay.room_id))].sort();if(!roomIds.length)return DepartureDevicePreviewResponseSchema.parse({rooms:[]});
  const stillOccupied=new Set(await roomsWithActualOccupants(tx,roomIds,{occupantIds:leaving.flatMap(row=>row.occupants.map(person=>person.id)),roomBlockStayIds:reservation.mode==='ROOM_BLOCK'?leaving.map(row=>row.stay.id):[]}));
  const rooms=await tx.selectFrom('room as r').innerJoin('building as b','b.id','r.building_id').select(['r.id','r.number','r.building_id','b.name as buildingName']).where('r.id','in',roomIds).where('b.key_mode','=','DEVICE').where('r.archived_at','is',null).where('b.archived_at','is',null).orderBy('r.id').execute();
  return DepartureDevicePreviewResponseSchema.parse({rooms:await Promise.all(rooms.filter(room=>!stillOccupied.has(room.id)).map(async room=>({roomId:room.id,roomNumber:redactSensitiveText(room.number),buildingName:redactSensitiveText(room.buildingName),buildingId:room.building_id,impact:await roomCheckoutImpact(tx,room.id,leaving.filter(row=>row.stay.room_id===room.id).map(row=>row.stay.id))})))});
 });
}
