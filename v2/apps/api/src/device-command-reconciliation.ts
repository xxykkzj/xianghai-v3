import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { Database } from '@hms/db';
import type { FastifyRequest } from 'fastify';
import { DeviceCommandPayloadSchema, DeviceCommandRejectionSchema, DeviceCommandResultSchema, IdSchema, ReconcileDeviceCommandSchema, StaffDeviceCommandResponseSchema, capabilitiesForRoles, createApiError, type ReconcileDeviceCommand } from '@hms/contracts';
import { authenticate } from './authentication.js';
import { lockCardIdentities, requireCardIdentityAvailable } from './card-identity.js';
import { requireRoomDeviceFence } from './card-risk.js';
import { requireDeskCommandAccess } from './device-control.js';
import { authorizeOwnDeviceCommand, currentReissue, deviceCommandView } from './device-command-business.js';
import { ApiFailure } from './errors.js';
import { asJson, requireVersion } from './inventory-common.js';
import { idempotent } from './mutations.js';
import { dateInterval } from './reservation-common.js';
import { lockReservationRooms } from './reservation-locks.js';
import { requestHash } from './security.js';
import type { Runtime } from './runtime.js';
import type { PersonalDataServices } from './personal-data.js';
import { protectDeviceReason, protectedDeviceRequest } from './device-reasons.js';
type Tx=Transaction<Database>;
function fail(code:'COMMAND_TARGET_CHANGED'|'COMMAND_RESULT_CONFLICT'|'COMMAND_RESULT_MISMATCH'='COMMAND_TARGET_CHANGED'):never {throw new ApiFailure(409,code);}
/** Caller holds the current actor row. The original UNKNOWN result is never rewritten. */
export async function reconcileDeviceCommand(db:Tx,actorId:string,commandId:string,input:ReconcileDeviceCommand,requestId:string,services?:PersonalDataServices) {
 const value=ReconcileDeviceCommandSchema.parse(input),legacyHash=requestHash({commandId,input:value}),hash=services?.fingerprintRequest(legacyHash)??legacyHash;
 const initial=await db.selectFrom('device_command').selectAll().where('id','=',commandId).where('actor_id','=',actorId).executeTakeFirst();if(!initial)throw new ApiFailure(404,'NOT_FOUND');
 if(initial.kind!=='ISSUE'||!initial.room_id||!initial.room_stay_id)fail();
 await lockReservationRooms(db,[initial.room_id]);if(value.decision==='REGISTER_CARD')await requireRoomDeviceFence(db,[initial.room_id]);
 const stayBefore=await db.selectFrom('room_stay').selectAll().where('id','=',initial.room_stay_id).executeTakeFirstOrThrow();
 await db.selectFrom('reservation').select('id').where('id','=',stayBefore.reservation_id).forUpdate().execute();
 const stay=await db.selectFrom('room_stay').selectAll().where('id','=',stayBefore.id).forUpdate().executeTakeFirstOrThrow();
 const cards=await db.selectFrom('key_card').selectAll().where('room_stay_id','=',stay.id).orderBy('id').forUpdate().execute();
 const read=await db.selectFrom('device_command').selectAll().where('id','=',value.readCommandId).where('actor_id','=',actorId).executeTakeFirst();
 if(!read||read.kind!=='READ'||read.desk_id!==initial.desk_id||!read.claimed_at||!read.finished_at)fail('COMMAND_RESULT_MISMATCH');
 const raw=await db.selectFrom('device_command_result').selectAll().where('command_id','=',read.id).executeTakeFirst();if(!raw)fail('COMMAND_RESULT_MISMATCH');
 const observation=DeviceCommandResultSchema.parse(raw.result);if(observation.kind!=='READ')fail('COMMAND_RESULT_MISMATCH');
 const hasCard=observation.outcome==='SUCCESS'&&read.state==='SUCCEEDED'&&observation.card!==null;
 const noCard=observation.outcome==='FAILED'&&read.state==='FAILED'&&observation.errorCode==='NO_CARD'&&observation.card===null&&!(observation.observations?.length);
 if(!hasCard&&!noCard)fail('COMMAND_RESULT_MISMATCH');
 if(observation.card)await lockCardIdentities(db,{chipSerials:[observation.card.chipSerial]});
 const room=await db.selectFrom('room').select(['id','building_id','lock_code']).where('id','=',initial.room_id).executeTakeFirstOrThrow();await requireDeskCommandAccess(db,actorId,initial.desk_id,room.building_id);
 // A successful read from a different known building cannot be used as private evidence here.
 if(observation.card){const known=await db.selectFrom('room').select('building_id').where('lock_code','=',observation.card.lockCode).execute();for(const target of known)await requireDeskCommandAccess(db,actorId,initial.desk_id,target.building_id);}
 await db.selectFrom('device_command').select('id').where('id','in',[commandId,read.id].sort()).orderBy('id').forUpdate().execute();
 const command=await db.selectFrom('device_command').selectAll().where('id','=',commandId).executeTakeFirstOrThrow();
 const previousRead=await db.selectFrom('device_command_read_reconciliation').select('command_id').where('read_command_id','=',read.id).executeTakeFirst();if(previousRead&&previousRead.command_id!==commandId)fail('COMMAND_RESULT_CONFLICT');
 const previous=await db.selectFrom('device_command_reconciliation').selectAll().where('read_command_id','=',read.id).where('decision','=',value.decision).executeTakeFirst();
 if(previous){if(previous.command_id!==commandId||previous.request_hash!==hash&&previous.request_hash!==legacyHash)fail('COMMAND_RESULT_CONFLICT');return deviceCommandView(db,command);}
 if(command.state!=='UNKNOWN'&&command.business_state!=='REQUIRES_RECONCILIATION')fail();
 const after=command.finished_at??command.unknown_after;if(!after||read.claimed_at<after)fail('COMMAND_RESULT_MISMATCH');
 requireVersion(stay.version,value.expectedStayVersion);if(!stay.active||!['RESERVED','IN_HOUSE'].includes(stay.status)||stay.room_id!==command.room_id)fail();
 const payload=DeviceCommandPayloadSchema.parse(command.payload);if(payload.kind!=='ISSUE'||room.lock_code!==payload.lockCode)fail();
 // Preserve PostgreSQL timestamp precision: an older read cannot resurrect cards invalidated by a completed room action.
 const checkout=await db.selectFrom('room_checkout_intent as c').select('c.id').where('c.room_id','=',room.id).where('c.completed_at','is not',null).where(eb=>eb.or([
  eb('c.completed_at','>=',sql<Date>`(select claimed_at from device_command where id=${read.id}::uuid)`),
  ...(value.decision==='REGISTER_CARD'?[eb('c.completed_at','>=',sql<Date>`(select claimed_at from device_command where id=${command.id}::uuid)`)]:[]),
 ])).executeTakeFirst();if(checkout)fail();
 const settings=await db.selectFrom('stay_settings').select('card_expiry_local_time').where('singleton','=',true).forShare().executeTakeFirstOrThrow();if(!settings.card_expiry_local_time)throw new ApiFailure(409,'CARD_EXPIRY_REQUIRED');
 const during=dateInterval(stay.during),earliest=Date.parse(`${during.from}T00:00:00+08:00`),latest=Date.parse(`${during.to}T${settings.card_expiry_local_time.slice(0,5)}:00+08:00`);
 if(observation.card&&(observation.card.lockCode!==payload.lockCode||Date.parse(observation.card.validFrom)<Math.max(earliest,Date.parse(payload.validFrom))||Date.parse(observation.card.validUntil)>Math.min(latest,Date.parse(payload.validUntil))))fail('COMMAND_RESULT_MISMATCH');
 const facts=await db.selectFrom('device_command_card').selectAll().select([sql<Date>`lower(valid)`.as('valid_from'),sql<Date>`upper(valid)`.as('valid_until')]).where('command_id','=',commandId).execute();
 const reconciled=await db.selectFrom('device_command_reconciliation').selectAll().where('command_id','=',commandId).execute();
 const confirmed=new Set([...facts.map(f=>f.key_card_id),...reconciled.map(r=>r.key_card_id)].filter((id):id is string=>id!==null));
 const protectedReason=protectDeviceReason(services,actorId,value.reason);
 let keyCardId:string|null=null;const now=(await sql<{now:Date}>`select clock_timestamp() as now`.execute(db)).rows[0]!.now;
 if(value.decision==='REGISTER_CARD') {
  if(!hasCard||!observation.card)fail('COMMAND_RESULT_MISMATCH');const card=observation.card;
  const known=facts.filter(f=>f.chip_serial===card.chipSerial);
  if(known.length>1||known.some(f=>f.voided_at||f.valid_from.valueOf()!==Date.parse(card.validFrom)||f.valid_until.valueOf()!==Date.parse(card.validUntil)))fail('COMMAND_RESULT_MISMATCH');
  const already=cards.find(c=>c.chip_serial===card.chipSerial&&confirmed.has(c.id));
  if(already) {keyCardId=already.id;if(!['ISSUED','LOST'].includes(already.state))fail();if(reconciled.some(r=>r.key_card_id===keyCardId&&r.decision==='REGISTER_CARD')&&!known.some(f=>!f.key_card_id))fail('COMMAND_RESULT_CONFLICT');}
  else {
   if(confirmed.size>=payload.amount)fail('COMMAND_RESULT_CONFLICT');await requireCardIdentityAvailable(db,{chipSerial:card.chipSerial});keyCardId=randomUUID();
   await db.insertInto('key_card').values({id:keyCardId,room_stay_id:stay.id,room_id:room.id,lock_code_snapshot:payload.lockCode,valid:`[${card.validFrom},${card.validUntil})`,issue_kind:payload.issueKind,source:'DEVICE',chip_serial:card.chipSerial,issued_by:actorId,issued_at:raw.reported_at}).execute();
   await db.insertInto('key_card_event').values({id:randomUUID(),key_card_id:keyCardId,type:'DEVICE_RECOVERED',actor_id:actorId,occurred_at:raw.reported_at,details:{commandId,readCommandId:read.id,reason:protectedReason.reference,reasonEventId:protectedReason.eventId}}).execute();
   await db.updateTable('room_stay').set({version:sql<number>`version+1`,updated_at:now}).where('id','=',stay.id).execute();await db.updateTable('reservation').set({version:sql<number>`version+1`,updated_at:now}).where('id','=',stay.reservation_id).execute();
  }
  for(const fact of known)if(!fact.key_card_id)await db.updateTable('device_command_card').set({key_card_id:keyCardId,binding_error:null}).where('command_id','=',commandId).where('ordinal','=',fact.ordinal).execute();
  confirmed.add(keyCardId);
 } else {
  if(facts.some(f=>!f.key_card_id&&!f.voided_at))fail('COMMAND_RESULT_CONFLICT');
  if(observation.card&&!cards.some(c=>c.chip_serial===observation.card!.chipSerial&&confirmed.has(c.id)))fail('COMMAND_RESULT_CONFLICT');
  if(value.acknowledgedUnverifiedCount!==Math.max(0,payload.amount-confirmed.size))fail();
  if(await currentReissue(db).where('r.command_id','=',commandId).executeTakeFirst())fail('COMMAND_RESULT_CONFLICT');
 }
 if(!previousRead)await db.insertInto('device_command_read_reconciliation').values({read_command_id:read.id,command_id:commandId}).execute();
 if(reconciled.length>=201)fail('COMMAND_RESULT_CONFLICT');
 const id=randomUUID();await db.insertInto('device_command_reconciliation').values({id,command_id:commandId,read_command_id:read.id,actor_id:actorId,decision:value.decision,key_card_id:keyCardId,confirmed_count:confirmed.size,unverified_count:Math.max(0,payload.amount-confirmed.size),request_hash:hash,reason:protectedReason.reference,after_report:command.finished_at!==null,created_at:sql<Date>`clock_timestamp()`}).execute();
 await db.insertInto('audit_event').values({id:protectedReason.eventId,actor_id:actorId,action:'device-command.reconciled',entity_type:'device_command',entity_id:commandId,before_after:{readCommandId:read.id,decision:value.decision,keyCardId,confirmedCount:confirmed.size,unverifiedCount:Math.max(0,payload.amount-confirmed.size),...protectedReason.metadata},request_id:requestId}).execute();
 return deviceCommandView(db,command);
}
export async function reconcileDeviceCommandWrite(runtime:Runtime,request:FastifyRequest,commandId:string,input:ReconcileDeviceCommand) {
 if(!request.actor)throw new ApiFailure(401,'AUTH_REQUIRED');const actorId=request.actor.id,key=request.headers['idempotency-key'];if(!IdSchema.safeParse(key).success)throw new ApiFailure(400,'IDEMPOTENCY_REQUIRED');const operation=`device-command.reconciled:${commandId}`;
 return runtime.db.transaction().execute(async db=>{await db.selectFrom('staff').select('id').where('id','=',actorId).forUpdate().execute();const actor=await authenticate(db,request);if(!capabilitiesForRoles(actor.roles).includes('devices.commands'))throw new ApiFailure(403,'FORBIDDEN');
  const previous=await db.selectFrom('idempotency').select('operation').where('actor_id','=',actorId).where('key','=',key as string).executeTakeFirst();if(previous&&previous.operation!==operation)throw new ApiFailure(409,'IDEMPOTENCY_CONFLICT');
  // Current scope is checked before replay. All target rows are locked by the core before any mutation.
  const command=await db.selectFrom('device_command').selectAll().where('id','=',commandId).where('actor_id','=',actorId).executeTakeFirst();if(!command)throw new ApiFailure(404,'NOT_FOUND');
  if(previous)await authorizeOwnDeviceCommand(db,actorId,commandId);else if(command.room_id)await lockReservationRooms(db,[command.room_id]);
  const protectedInput=await protectedDeviceRequest(db,runtime.personalData,actorId,operation,key as string,input);
  return idempotent(db,actorId,operation,key as string,protectedInput,async()=>{
   await sql`savepoint device_command_reconcile`.execute(db);
   try{const result=await reconcileDeviceCommand(db,actorId,commandId,input,request.id,runtime.personalData);await sql`set constraints all immediate`.execute(db);await sql`release savepoint device_command_reconcile`.execute(db);return{status:201,body:asJson(StaffDeviceCommandResponseSchema.parse(result))};}
   catch(error){if(!(error instanceof ApiFailure)||error.status>=500)throw error;await sql`rollback to savepoint device_command_reconcile`.execute(db);await sql`release savepoint device_command_reconcile`.execute(db);const scopeRoom=command.room_id?await db.selectFrom('room').select('building_id').where('id','=',command.room_id).executeTakeFirst():undefined;await requireDeskCommandAccess(db,actorId,command.desk_id,scopeRoom?.building_id);await db.insertInto('audit_event').values({actor_id:actorId,action:'device-command.reconciliation.rejected',entity_type:'device_command',entity_id:commandId,before_after:{decision:input.decision,errorCode:error.code},request_id:request.id}).execute();return{status:error.status,body:asJson(DeviceCommandRejectionSchema.parse(createApiError(error.code,request.id,{commandScope:{deskId:command.desk_id,roomId:command.room_id}})))};}
  });});
}
