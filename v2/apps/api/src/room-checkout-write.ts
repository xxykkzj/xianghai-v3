import type { FastifyRequest } from 'fastify';
import type { Transaction } from 'kysely';
import { sql } from 'kysely';
import type { Database } from '@hms/db';
import { capabilitiesForRoles, createApiError, IdSchema, RoomCheckoutResponseSchema, RoomCheckoutOperationReceiptSchema, type ConfirmRoomCheckout, type DispatchRoomCheckout } from '@hms/contracts';
import { redactSensitive } from '@hms/domain';
import { authenticate } from './authentication.js';
import { requireDeskCommandAccess } from './device-control.js';
import { ApiFailure } from './errors.js';
import { asJson, constraintFailure } from './inventory-common.js';
import { idempotent } from './mutations.js';
import { protectedDeviceRequest } from './device-reasons.js';
import { lockReservationRooms } from './reservation-locks.js';
import { confirmRoomCheckout, dispatchRoomCheckout } from './room-checkout.js';
import type { Runtime } from './runtime.js';
async function currentActor(db:Transaction<Database>,req:FastifyRequest,write:boolean){if(!req.actor)throw new ApiFailure(401,'AUTH_REQUIRED');let q=db.selectFrom('staff').select('id').where('id','=',req.actor.id);q=write?q.forUpdate():q.forShare();await q.execute();return authenticate(db,req);}
async function deskScope(db:Transaction<Database>,actorId:string,roomId:string,deskId:string){await lockReservationRooms(db,[roomId]);const room=await db.selectFrom('room').select('building_id').where('id','=',roomId).executeTakeFirstOrThrow();await requireDeskCommandAccess(db,actorId,deskId,room.building_id);}
export async function roomCheckoutWrite(runtime:Runtime,req:FastifyRequest,roomId:string,action:{kind:'DISPATCH';id:string;input:DispatchRoomCheckout}|{kind:'CONFIRM';input:ConfirmRoomCheckout}){
 const key=IdSchema.safeParse(req.headers['idempotency-key']);if(!key.success)throw new ApiFailure(400,'IDEMPOTENCY_REQUIRED');
 const operation=action.kind==='DISPATCH'?`room.checkout.dispatched:${roomId}:${action.id}`:`room.checkout.confirmed:${roomId}`;
 return runtime.db.transaction().execute(async db=>{const actor=await currentActor(db,req,true),capability=action.kind==='DISPATCH'?'devices.commands':'reservations.manage';if(!capabilitiesForRoles(actor.roles).includes(capability))throw new ApiFailure(403,'FORBIDDEN');
  // Replayed writes recheck current desk assignments; an old receipt is not authority.
  if(action.kind==='DISPATCH')await deskScope(db,actor.id,roomId,action.input.deskId);
  const reused=await db.selectFrom('idempotency').select('operation').where('actor_id','=',actor.id).where('key','=',key.data).where('operation','!=',operation).executeTakeFirst();if(reused)throw new ApiFailure(409,'IDEMPOTENCY_CONFLICT');
  const protectedInput=action.kind==='CONFIRM'?await protectedDeviceRequest(db,runtime.personalData,actor.id,operation,key.data,action.input):action.input;
  return idempotent(db,actor.id,operation,key.data,protectedInput,async()=>{await sql`savepoint room_checkout_write`.execute(db);try{const result=action.kind==='DISPATCH'?await dispatchRoomCheckout(db,actor.id,roomId,action.id,action.input):await confirmRoomCheckout(db,actor.id,roomId,action.input,runtime.personalData);await db.insertInto('audit_event').values({actor_id:actor.id,action:operation.split(':')[0]!,entity_type:result.entityType,entity_id:result.entityId,before_after:asJson(redactSensitive(result.beforeAfter)),request_id:req.id}).execute();await sql`set constraints all immediate`.execute(db);await sql`release savepoint room_checkout_write`.execute(db);return {status:result.status,body:result.body};}catch(error){const failure=constraintFailure(error);if(!failure||failure.status>=500)throw error;await sql`rollback to savepoint room_checkout_write`.execute(db);await sql`release savepoint room_checkout_write`.execute(db);return {status:failure.status,body:asJson(createApiError(failure.code,req.id,failure.details))};}});
 });
}
export async function roomCheckoutReceipt(runtime:Runtime,req:FastifyRequest,key:string){return runtime.db.transaction().execute(async db=>{const actor=await currentActor(db,req,false);if(!capabilitiesForRoles(actor.roles).includes('reservations.manage'))throw new ApiFailure(403,'FORBIDDEN');const row=await db.selectFrom('idempotency').select(['operation','response','status_code']).where('actor_id','=',actor.id).where('key','=',key).where('operation','like','room.checkout.%').executeTakeFirst();if(!row)return RoomCheckoutOperationReceiptSchema.parse({state:'NOT_FOUND'});
 if(row.operation.startsWith('room.checkout.dispatched:')){if(!capabilitiesForRoles(actor.roles).includes('devices.commands'))throw new ApiFailure(403,'FORBIDDEN');const parsed=RoomCheckoutResponseSchema.safeParse(row.response);if(parsed.success&&parsed.data.intent.deskId)await deskScope(db,actor.id,parsed.data.intent.roomId,parsed.data.intent.deskId);}
 return RoomCheckoutOperationReceiptSchema.parse({state:'COMPLETED',status:row.status_code,body:row.response});});}
