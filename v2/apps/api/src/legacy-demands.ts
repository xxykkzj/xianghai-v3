import type {Kysely,Transaction} from 'kysely';
import type {Database} from '@hms/db';
/** Explicit migrated requests, not stays or automatic placement constraints. */
export async function readLegacyRoomDemands(db:Kysely<Database>|Transaction<Database>,reservationId:string){
 const rows=await db.selectFrom('reservation_room_demand as d').innerJoin('room_type as t','t.id','d.room_type_id').select(['d.id','d.room_type_id','t.name','d.during','d.room_count','d.gender_key','d.state','d.version']).where('d.reservation_id','=',reservationId).orderBy('d.id').execute();
 return rows.map(row=>{const match=/^\[([^,]+),([^\)]+)\)$/.exec(row.during);if(!match?.[1]||!match[2])throw new Error('ROOM_DEMAND_RANGE_INVALID');return {id:row.id,roomTypeId:row.room_type_id,roomTypeName:row.name,during:{from:match[1],to:match[2]},roomCount:row.room_count,gender:row.gender_key,state:row.state,version:row.version};});
}
