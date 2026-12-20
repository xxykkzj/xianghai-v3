import { configureDeviceResultTransaction, type DeviceResultApplyOptions } from './device-result-transaction.js';
import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Selectable, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Database, DeviceCommandTable, RoomCheckoutIntentTable } from '@hms/db';
import { DeviceCommandPayloadSchema, DeviceCommandResultSchema, RoomCheckoutPreviewSchema, RoomCheckoutResponseSchema, RoomCheckoutsResponseSchema, type ConfirmRoomCheckout, type DispatchRoomCheckout, type RoomCheckoutDeskSelection, type RoomCheckoutImpactConfirmation } from '@hms/contracts';
import { businessDateAt, redactSensitiveText } from '@hms/domain';
import { protectDeviceReason } from './device-reasons.js';
import type { PersonalDataServices } from './personal-data.js';
import { requireRoomDeviceFence } from './card-risk.js';
import { requireDeskCommandAccess } from './device-control.js';
import { ApiFailure } from './errors.js';
import { asJson, requireVersion, type InventoryChange } from './inventory-common.js';
import { lockReservationRooms } from './reservation-locks.js';
import { requestHash } from './security.js';
type Db = Kysely<Database>; type Tx = Transaction<Database>; type Command = Selectable<DeviceCommandTable>; type Intent = Selectable<RoomCheckoutIntentTable>;
const execution = z.strictObject({ cards:z.array(z.strictObject({id:z.uuid(),version:z.number().int()})), physical:z.array(z.strictObject({commandId:z.uuid(),ordinal:z.number().int()})) });
const commandContext = z.strictObject({kind:z.literal('CHECKOUT'),intentId:z.uuid(),impactSnapshot:z.string().regex(/^[0-9a-f]{64}$/).optional()});
async function clock(db:Db){return (await sql<{now:Date}>`select clock_timestamp() as now`.execute(db)).rows[0]!.now;}
async function roomDetails(db:Db,id:string){const room=await db.selectFrom('room as r').innerJoin('building as b','b.id','r.building_id').select(['r.id','r.number','r.building_id','r.lock_code','r.archived_at','b.key_mode','b.archived_at as building_archived_at']).where('r.id','=',id).executeTakeFirst();if(!room)throw new ApiFailure(404,'NOT_FOUND');return room;}
/** Actual occupancy across all orders; optional exclusions are validated server-side departure IDs. */
export async function roomsWithActualOccupants(db:Db,roomIds:readonly string[],departing:{occupantIds:readonly string[];roomBlockStayIds:readonly string[]}={occupantIds:[],roomBlockStayIds:[]}):Promise<string[]>{
 if(!roomIds.length)return [];
 const result=await sql<{room_id:string}>`select distinct s.room_id from room_stay s join reservation r on r.id=s.reservation_id where s.room_id=any(${[...roomIds]}::uuid[]) and s.status<>'UNUSED' and ((r.mode='ROOM_BLOCK' and s.actual_check_in_at is not null and s.actual_check_out_at is null and not (s.id=any(${[...departing.roomBlockStayIds]}::uuid[]))) or exists(select 1 from room_stay_occupant o where o.room_stay_id=s.id and o.active and o.release_kind is distinct from 'UNUSED' and o.actual_check_in_at is not null and o.actual_check_out_at is null and not (o.id=any(${[...departing.occupantIds]}::uuid[]))))`.execute(db);
 return result.rows.map(row=>row.room_id);
}
export async function roomHasActualOccupants(db:Db,roomId:string):Promise<boolean>{return (await roomsWithActualOccupants(db,[roomId])).length>0;}
async function currentFacts(db:Db,roomId:string){
 const cards=await db.selectFrom('key_card').select(['id','room_stay_id','version','state','printed_card_number','chip_serial',sql<Date>`lower(valid)`.as('valid_from'),sql<Date>`upper(valid)`.as('valid_until')]).where('room_id','=',roomId).where('state','in',['ISSUED','LOST']).orderBy('id').execute();
 const physical=await db.selectFrom('device_command_card as c').innerJoin('device_command as d','d.id','c.command_id').select(['c.command_id as commandId','c.ordinal','c.chip_serial',sql<Date>`lower(c.valid)`.as('valid_from'),sql<Date>`upper(c.valid)`.as('valid_until')]).where('d.room_id','=',roomId).where('c.key_card_id','is',null).where('c.voided_at','is',null).orderBy('c.command_id').orderBy('c.ordinal').execute();
 const unknown=await db.selectFrom('device_command').select('id').where('room_id','=',roomId).where('kind','=','ISSUE').where('state','in',['CLAIMED','UNKNOWN']).orderBy('id').execute();
 return {cards,physical,unknown:unknown.map(c=>c.id)};
}
/** Future-valid cards are physical facts, so every not-yet-expired card is included. The hash omits departing cards, whose return flags change during departure. */
export async function roomCheckoutImpact(db:Db,roomId:string,departingStayIds:readonly string[]){
 const facts=await currentFacts(db,roomId),now=await clock(db),scope=[...new Set(departingStayIds)].sort();
 const cards=facts.cards.filter(c=>!scope.includes(c.room_stay_id)&&c.valid_until>now).map(c=>({id:c.id,stayId:c.room_stay_id,version:c.version,state:c.state,validFrom:c.valid_from.toISOString(),validUntil:c.valid_until.toISOString()}));
 const physical=facts.physical.filter(c=>c.valid_until>now).map(c=>({commandId:c.commandId,ordinal:c.ordinal,chipSerial:c.chip_serial,validFrom:c.valid_from.toISOString(),validUntil:c.valid_until.toISOString()}));
 const batches = await db.selectFrom('card_batch_room as l').innerJoin('card_batch as b', 'b.id', 'l.batch_id')
   .select(['l.id as linkId', 'b.id as batchId', 'b.card_count', 'b.returned_count', 'b.expires_on'])
   .where('l.room_id', '=', roomId).where('l.removed_at', 'is', null)
   .where('b.source', '=', 'MANUAL')
   .where('b.marked_disabled_in_lock', '=', false)
   .whereRef('b.returned_count', '<', 'b.card_count').where('b.expires_on', '>=', businessDateAt(now))
   .orderBy('b.id').execute();
 // 一批可跨房，未收的卡无法逐张归到某个离店段，按可能受影响的上限提示。
 const outstanding = batches.reduce((sum, batch) => sum + batch.card_count - batch.returned_count, 0);
 const snapshot = requestHash({roomId,departingStayIds:scope,cards,physical,...(batches.length ? { batches } : {})});
 return {snapshot,otherStayCardCount:cards.length,unboundCardCount:physical.length + outstanding};
}
function requireImpactConfirmation(roomId:string,impact:Awaited<ReturnType<typeof roomCheckoutImpact>>,confirmation?:RoomCheckoutImpactConfirmation){
 if(confirmation){if(confirmation.snapshot!==impact.snapshot)throw new ApiFailure(409,'ROOM_CHECKOUT_CONFIRMATION_STALE',{roomId,impact});}
 else if(impact.otherStayCardCount+impact.unboundCardCount>0)throw new ApiFailure(409,'ROOM_CHECKOUT_CONFIRMATION_REQUIRED',{roomId,impact});
}
const impactCancellationCodes=['ROOM_CHECKOUT_CONFIRMATION_REQUIRED','ROOM_CHECKOUT_CONFIRMATION_STALE'];
async function retryState(db:Db,intent:Intent){
 const command=intent.command_id?await db.selectFrom('device_command').select(['state','claimed_at','business_state','business_error']).where('id','=',intent.command_id).executeTakeFirst():undefined;
 const replacement=await db.selectFrom('room_checkout_intent').select('id').where('previous_intent_id','=',intent.id).executeTakeFirst();
 const latest=await db.selectFrom('room_checkout_intent').select('id').where('room_id','=',intent.room_id).orderBy('created_at','desc').orderBy('id','desc').limit(1).executeTakeFirst();
 const retryable=Boolean(latest?.id===intent.id&&intent.cancelled_at&&!intent.completed_at&&!intent.captured_at&&intent.occurrence_kind==='NOW'&&impactCancellationCodes.includes(intent.cancellation_reason??'')&&!replacement&&command?.state==='FAILED'&&command.claimed_at===null&&command.business_state==='NO_CHANGE'&&impactCancellationCodes.includes(command.business_error??''));
 return {command,replacementIntentId:replacement?.id??null,retryable};
}
async function previewScope(db:Db,roomId:string){
 const open=await db.selectFrom('room_checkout_intent').select('departing_stay_ids').where('room_id','=',roomId).where('completed_at','is',null).where('cancelled_at','is',null).executeTakeFirst();if(open)return open.departing_stay_ids;
 const candidates=await db.selectFrom('room_checkout_intent').selectAll().where('room_id','=',roomId).where('cancellation_reason','in',impactCancellationCodes).where('completed_at','is',null).where('captured_at','is',null).where('occurrence_kind','=','NOW').where(eb=>eb.not(eb.exists(eb.selectFrom('room_checkout_intent as replacement').select('replacement.id').whereRef('replacement.previous_intent_id','=','room_checkout_intent.id')))).orderBy('created_at','desc').orderBy('id').limit(1).execute();
 const candidate=candidates[0];return candidate&&(await retryState(db,candidate)).retryable?candidate.departing_stay_ids:[];
}
async function preview(db:Db,roomId:string){const room=await roomDetails(db,roomId);const facts=await currentFacts(db,roomId),occupied=await roomHasActualOccupants(db,roomId);const fenced=await db.selectFrom('device_command').select('id').where('room_id','=',roomId).where('kind','=','CHECKOUT').where(eb=>eb.or([eb('state','in',['CLAIMED','UNKNOWN']),eb.and([eb('state','=','SUCCEEDED'),eb('business_applied_at','is',null)])])).executeTakeFirst();
 const impact=await roomCheckoutImpact(db,roomId,await previewScope(db,roomId));
 const values={roomId,impact,roomNumber:redactSensitiveText(room.number),occupied,blocked:Boolean(fenced),cards:facts.cards.map(c=>({id:c.id,version:c.version,state:c.state,printedCardNumber:c.printed_card_number,chipSerial:c.chip_serial,validFrom:c.valid_from.toISOString(),validUntil:c.valid_until.toISOString()})),unboundCards:facts.physical.map(c=>({commandId:c.commandId,ordinal:c.ordinal,chipSerial:c.chip_serial,validFrom:c.valid_from.toISOString(),validUntil:c.valid_until.toISOString()})),unresolvedIssueCommandIds:facts.unknown};return RoomCheckoutPreviewSchema.parse({...values,snapshot:requestHash(values)});
}
export async function previewRoomCheckout(db:Db,roomId:string){return db.transaction().setIsolationLevel('repeatable read').execute(tx=>preview(tx,roomId));}
async function intentView(db:Db,intent:Intent){const {command,replacementIntentId,retryable}=await retryState(db,intent);
 const state=intent.cancelled_at?'CANCELLED':intent.completed_at?'COMPLETED':command?.state==='SUCCEEDED'?'UNKNOWN':command?.state??(intent.occurrence_kind==='BACKFILL'?'BACKFILL_REVIEW':intent.desk_id?'WAITING_DEVICE':'WAITING_DESK');
 return {id:intent.id,roomId:intent.room_id,version:intent.version,sourceEventId:intent.source_event_id,previousIntentId:intent.previous_intent_id,replacementIntentId,retryable,occurrenceKind:intent.occurrence_kind,deskId:intent.desk_id,commandId:intent.command_id,state,createdAt:intent.created_at.toISOString(),completedAt:intent.completed_at?.toISOString()??null,cancelledAt:intent.cancelled_at?.toISOString()??null,completionKind:intent.completion_kind};
}
export async function readRoomCheckouts(db:Db,roomId:string){await roomDetails(db,roomId);const rows=await db.selectFrom('room_checkout_intent').selectAll().where('room_id','=',roomId).orderBy('created_at','desc').orderBy('id').limit(100).execute();return RoomCheckoutsResponseSchema.parse({intents:await Promise.all(rows.map(row=>intentView(db,row)))});}
async function change(db:Db,id:string):Promise<InventoryChange>{const intent=await db.selectFrom('room_checkout_intent').selectAll().where('id','=',id).executeTakeFirstOrThrow();return {status:200,body:asJson(RoomCheckoutResponseSchema.parse({intent:await intentView(db,intent)})),entityType:'room_checkout_intent',entityId:id,beforeAfter:{roomId:intent.room_id,commandId:intent.command_id,completionKind:intent.completion_kind},notify:false};}
/** Room locks precede this call. WAITING/PENDING is cancellable; execution has an absolute fence. */
export async function cancelPendingRoomCheckouts(db:Tx,roomIds:readonly string[]):Promise<void>{
 if(!roomIds.length)return;await requireRoomDeviceFence(db,roomIds);const now=await clock(db);
 const intents=await db.selectFrom('room_checkout_intent').selectAll().where('room_id','in',[...new Set(roomIds)].sort()).where('completed_at','is',null).where('cancelled_at','is',null).orderBy('room_id').orderBy('id').forUpdate().execute();
 for(const intent of intents){if(intent.command_id){const c=await db.selectFrom('device_command').selectAll().where('id','=',intent.command_id).forUpdate().executeTakeFirstOrThrow();if(['CLAIMED','UNKNOWN'].includes(c.state))throw new ApiFailure(409,'ROOM_DEVICE_EXECUTION_BLOCKED');if(c.state==='SUCCEEDED'&&c.business_applied_at===null)throw new ApiFailure(409,'ROOM_DEVICE_EXECUTION_BLOCKED');if(c.state==='PENDING')await db.updateTable('device_command').set({state:'FAILED',finished_at:now,business_state:'NO_CHANGE',business_applied_at:now,business_error:'COMMAND_TARGET_CHANGED'}).where('id','=',c.id).execute();}
  await db.updateTable('room_checkout_intent').set({cancelled_at:now,cancellation_reason:'NEW_ROOM_USE',version:sql<number>`version+1`}).where('id','=',intent.id).execute();
 }
}
async function enqueue(db:Tx,intent:Intent,actor:string,deskId:string,confirmation?:RoomCheckoutImpactConfirmation):Promise<void>{
 if(intent.completed_at||intent.cancelled_at||intent.command_id)throw new ApiFailure(409,'STAY_STATE_CONFLICT');
 await requireRoomDeviceFence(db,[intent.room_id]);if(await roomHasActualOccupants(db,intent.room_id))throw new ApiFailure(409,'ROOM_IN_USE');
 const room=await roomDetails(db,intent.room_id);if(room.key_mode!=='DEVICE'||!room.lock_code||room.archived_at||room.building_archived_at)throw new ApiFailure(409,'CARD_MODE_UNAVAILABLE');
 const impact=await roomCheckoutImpact(db,intent.room_id,intent.departing_stay_ids);requireImpactConfirmation(intent.room_id,impact,confirmation);
 await requireDeskCommandAccess(db,actor,deskId,room.building_id);const device=await db.selectFrom('device').selectAll().where('desk_id','=',deskId).where('revoked_at','is',null).forShare().executeTakeFirst(),now=await clock(db);
 await db.updateTable('room_checkout_intent').set({desk_id:deskId,version:sql<number>`version+1`}).where('id','=',intent.id).execute();
 // An offline encoder must never roll back the already recorded departure.
 if(!device||device.adapter_state!=='READY'||!device.last_seen_at||device.last_seen_at>now||now.valueOf()-device.last_seen_at.valueOf()>60000)return;
 const id=randomUUID();await db.insertInto('device_command').values({id,desk_id:deskId,target_device_id:device.id,actor_id:actor,room_id:intent.room_id,room_stay_id:null,key_card_id:null,kind:'CHECKOUT',payload:{kind:'CHECKOUT',lockCode:room.lock_code},context:{kind:'CHECKOUT',intentId:intent.id,impactSnapshot:impact.snapshot}}).execute();
 await db.updateTable('room_checkout_intent').set({command_id:id}).where('id','=',intent.id).execute();
 await db.insertInto('audit_event').values({actor_id:actor,action:'room.checkout.queued',entity_type:'room_checkout_intent',entity_id:intent.id,before_after:{roomId:intent.room_id,deskId,commandId:id},request_id:id}).execute();
}
/** Call once after the complete actual-departure batch, while every source room is locked. */
export async function afterActualDeparture(db:Tx,input:{departures:readonly {roomId:string;eventId:string}[];actorId:string|null;occurrenceKind:'NOW'|'BACKFILL';deviceCheckouts?:readonly RoomCheckoutDeskSelection[]}):Promise<void>{
 const last=new Map(input.departures.map(d=>[d.roomId,d.eventId]));
 const events=input.departures.length?await db.selectFrom('stay_event as e').innerJoin('room_stay as s','s.id','e.room_stay_id').select(['e.id','e.room_stay_id','s.room_id']).where('e.id','in',input.departures.map(d=>d.eventId)).where('e.type','in',['CHECKED_OUT','MOVED']).execute():[];
 if(input.departures.some(d=>!events.some(e=>e.id===d.eventId&&e.room_id===d.roomId)))throw new ApiFailure(409,'STAY_SELECTION_INVALID');
 if(input.deviceCheckouts?.some(s=>!last.has(s.roomId)))throw new ApiFailure(409,'STAY_SELECTION_INVALID');
 for(const [roomId,eventId] of [...last.entries()].sort(([a],[b])=>a.localeCompare(b))){if(await roomHasActualOccupants(db,roomId))continue;
  const room=await roomDetails(db,roomId);if(room.key_mode!=='DEVICE')continue;
  let intent=await db.selectFrom('room_checkout_intent').selectAll().where('room_id','=',roomId).where('completed_at','is',null).where('cancelled_at','is',null).forUpdate().executeTakeFirst();
  if(!intent){intent=await db.insertInto('room_checkout_intent').values({id:randomUUID(),created_at:sql<Date>`clock_timestamp()`,room_id:roomId,source_event_id:eventId,departing_stay_ids:[...new Set(events.filter(e=>e.room_id===roomId).map(e=>e.room_stay_id))].sort(),actor_id:input.actorId,occurrence_kind:input.occurrenceKind}).returningAll().executeTakeFirstOrThrow();await db.insertInto('audit_event').values({actor_id:input.actorId,action:'room.checkout.requested',entity_type:'room_checkout_intent',entity_id:intent.id,before_after:{roomId,sourceEventId:eventId,occurrenceKind:input.occurrenceKind},request_id:eventId}).execute();}
  const selected=input.deviceCheckouts?.find(d=>d.roomId===roomId);if(selected&&input.actorId&&input.occurrenceKind==='NOW'&&!intent.command_id)await enqueue(db,intent,input.actorId,selected.deskId,selected.impactConfirmation);
 }
}
export async function dispatchRoomCheckout(db:Tx,actor:string,roomId:string,intentId:string,input:DispatchRoomCheckout):Promise<InventoryChange>{
 await lockReservationRooms(db,[roomId]);let intent=await db.selectFrom('room_checkout_intent').selectAll().where('id','=',intentId).where('room_id','=',roomId).forUpdate().executeTakeFirst();if(!intent)throw new ApiFailure(404,'NOT_FOUND');requireVersion(intent.version,input.expectedVersion);if(intent.occurrence_kind==='BACKFILL')throw new ApiFailure(409,'STAY_STATE_CONFLICT');
 if(intent.cancelled_at){
  if(!(await retryState(db,intent)).retryable||await db.selectFrom('room_checkout_intent').select('id').where('room_id','=',roomId).where('cancelled_at','is',null).where('completed_at','is',null).executeTakeFirst())throw new ApiFailure(409,'STAY_STATE_CONFLICT');
  if(!input.impactConfirmation)throw new ApiFailure(409,'ROOM_CHECKOUT_CONFIRMATION_REQUIRED',{roomId,impact:await roomCheckoutImpact(db,roomId,intent.departing_stay_ids)});
  // A new authorization creates a new intent/command. No terminal physical command is replayed.
  const previous=intent;
  intent=await db.insertInto('room_checkout_intent').values({id:randomUUID(),created_at:sql<Date>`clock_timestamp()`,room_id:roomId,source_event_id:null,previous_intent_id:previous.id,departing_stay_ids:previous.departing_stay_ids,actor_id:actor,occurrence_kind:'NOW'}).returningAll().executeTakeFirstOrThrow();
  await db.insertInto('audit_event').values({actor_id:actor,action:'room.checkout.reconfirmed',entity_type:'room_checkout_intent',entity_id:intent.id,before_after:{roomId,previousIntentId:previous.id},request_id:intent.id}).execute();
 }
 await enqueue(db,intent,actor,input.deskId,input.impactConfirmation);return change(db,intent.id);
}
/** Broker holds room, desk/device and command locks. Snapshot never includes future late ISSUE facts. */
export async function validatePendingRoomCheckout(db:Tx,command:Command):Promise<void>{
 const context=commandContext.safeParse(command.context),payload=DeviceCommandPayloadSchema.safeParse(command.payload);if(!context.success||!command.room_id||!payload.success||payload.data.kind!=='CHECKOUT')throw new ApiFailure(409,'COMMAND_TARGET_CHANGED');
 const intent=await db.selectFrom('room_checkout_intent').selectAll().where('id','=',context.data.intentId).forUpdate().executeTakeFirst(),room=await roomDetails(db,command.room_id);
 if(!intent||intent.command_id!==command.id||intent.room_id!==command.room_id||intent.cancelled_at||intent.completed_at||intent.occurrence_kind==='BACKFILL'||room.key_mode!=='DEVICE'||room.lock_code!==payload.data.lockCode||room.archived_at||room.building_archived_at||await roomHasActualOccupants(db,command.room_id))throw new ApiFailure(409,'COMMAND_TARGET_CHANGED');
 await requireRoomDeviceFence(db,[command.room_id]);await requireDeskCommandAccess(db,command.actor_id,command.desk_id,room.building_id);const impact=await roomCheckoutImpact(db,command.room_id,intent.departing_stay_ids);
 try{requireImpactConfirmation(command.room_id,impact,context.data.impactSnapshot?{snapshot:context.data.impactSnapshot,confirmed:true}:undefined);}
 catch(error){if(!(error instanceof ApiFailure))throw error;await db.updateTable('room_checkout_intent').set({cancelled_at:await clock(db),cancellation_reason:error.code,version:sql<number>`version+1`}).where('id','=',intent.id).execute();throw error;}
 const facts=await currentFacts(db,command.room_id);
 await db.updateTable('room_checkout_intent').set({execution_snapshot:asJson(execution.parse({cards:facts.cards.map(c=>({id:c.id,version:c.version})),physical:facts.physical.map(c=>({commandId:c.commandId,ordinal:c.ordinal}))})),captured_at:await clock(db),version:sql<number>`version+1`}).where('id','=',intent.id).execute();
}
async function complete(db:Tx,intent:Intent,snapshot:z.infer<typeof execution>,at:Date,actor:string|null,kind:'DEVICE'|'MANUAL',reason:string|null,services?:PersonalDataServices){
 const eventId=randomUUID(),protectedReason=reason!==null&&actor?protectDeviceReason(services,actor,reason,eventId):null;
 await db.updateTable('room_checkout_intent').set({completed_at:at,completed_by:actor,completion_kind:kind,version:sql<number>`version+1`}).where('id','=',intent.id).execute();
 const bound:string[]=[];for(const fact of snapshot.physical){const row=await db.selectFrom('device_command_card').select('key_card_id').where('command_id','=',fact.commandId).where('ordinal','=',fact.ordinal).executeTakeFirst();if(row?.key_card_id)bound.push(row.key_card_id);}
 const ids=[...new Set([...snapshot.cards.map(c=>c.id),...bound])];const cards=ids.length?await db.selectFrom('key_card').select(['id','state']).where('room_id','=',intent.room_id).where('id','in',ids).orderBy('id').forUpdate().execute():[];
 for(const card of cards){if(!['ISSUED','LOST'].includes(card.state))continue;await db.updateTable('key_card').set({state:'REVOKED',version:sql<number>`version+1`,updated_at:at}).where('id','=',card.id).execute();await db.insertInto('key_card_event').values({id:randomUUID(),key_card_id:card.id,type:'ROOM_CHECKOUT',actor_id:actor,occurred_at:at,details:{intentId:intent.id,commandId:intent.command_id,completionKind:kind,reason:protectedReason?.reference??null,...(protectedReason?{reasonEventId:eventId}:{})}}).execute();}
 for(const fact of snapshot.physical)await db.updateTable('device_command_card').set({voided_at:at,voided_checkout_intent_id:intent.id}).where('command_id','=',fact.commandId).where('ordinal','=',fact.ordinal).where('voided_at','is',null).execute();
 await db.insertInto('audit_event').values({id:eventId,actor_id:actor,action:'room.checkout.completed',entity_type:'room_checkout_intent',entity_id:intent.id,before_after:{roomId:intent.room_id,commandId:intent.command_id,completionKind:kind,cardIds:ids,physicalCount:snapshot.physical.length,...(protectedReason?protectedReason.metadata:{})},request_id:intent.id}).execute();
}
export async function confirmRoomCheckout(db:Tx,actor:string,roomId:string,input:ConfirmRoomCheckout,services?:PersonalDataServices):Promise<InventoryChange>{
 await lockReservationRooms(db,[roomId]);await requireRoomDeviceFence(db,[roomId]);const current=await preview(db,roomId);if(current.occupied)throw new ApiFailure(409,'ROOM_IN_USE');if(current.snapshot!==input.snapshot)throw new ApiFailure(409,'STALE_VERSION',{roomCheckout:current});requireImpactConfirmation(roomId,current.impact,input.impactConfirmation);
 // Cancel an unclaimed automatic command before recording the separate manual physical action.
 await cancelPendingRoomCheckouts(db,[roomId]);const now=await clock(db),snapshot=execution.parse({cards:current.cards.map(c=>({id:c.id,version:c.version})),physical:current.unboundCards.map(c=>({commandId:c.commandId,ordinal:c.ordinal}))});
 const intent=await db.insertInto('room_checkout_intent').values({id:randomUUID(),created_at:sql<Date>`clock_timestamp()`,room_id:roomId,source_event_id:null,actor_id:actor,occurrence_kind:'NOW',execution_snapshot:asJson(snapshot),captured_at:now}).returningAll().executeTakeFirstOrThrow();await complete(db,intent,snapshot,now,actor,'MANUAL',input.reason,services);return change(db,intent.id);
}
/** A successful physical fact remains true even if the original employee was subsequently disabled. */
export async function applyRoomCheckoutResult(db:Db,commandId:string,options:DeviceResultApplyOptions={}):Promise<void>{
 const initial=await db.selectFrom('device_command').selectAll().where('id','=',commandId).executeTakeFirst();if(!initial||!initial.room_id||initial.kind!=='CHECKOUT')return;
 await db.transaction().execute(async tx=>{await configureDeviceResultTransaction(tx,options);await lockReservationRooms(tx,[initial.room_id!]);const context=commandContext.parse(initial.context),intent=await tx.selectFrom('room_checkout_intent').selectAll().where('id','=',context.intentId).forUpdate().executeTakeFirstOrThrow(),command=await tx.selectFrom('device_command').selectAll().where('id','=',commandId).forUpdate().executeTakeFirstOrThrow();if(command.business_applied_at)return;
  const raw=await tx.selectFrom('device_command_result').selectAll().where('command_id','=',commandId).executeTakeFirst();if(!raw)return;const result=DeviceCommandResultSchema.parse(raw.result);
  if(result.kind==='CHECKOUT'&&result.outcome==='SUCCESS'&&intent.execution_snapshot&&!intent.cancelled_at&&!intent.completed_at){await complete(tx,intent,execution.parse(intent.execution_snapshot),raw.reported_at,command.actor_id,'DEVICE',null);await tx.updateTable('device_command').set({business_applied_at:await clock(tx),business_state:'APPLIED',business_error:null}).where('id','=',commandId).execute();}
  else await tx.updateTable('device_command').set({business_applied_at:await clock(tx),business_state:result.outcome==='UNKNOWN'?'REQUIRES_RECONCILIATION':'NO_CHANGE',business_error:result.outcome==='UNKNOWN'?'COMMAND_RESULT_UNKNOWN':null}).where('id','=',commandId).execute();
 });
}
