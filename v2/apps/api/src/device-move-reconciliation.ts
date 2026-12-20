import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { DeviceCommandPayloadSchema, DeviceCommandResultSchema, type ReconcileDeviceMove } from '@hms/contracts';
import { ApiFailure } from './errors.js';
import { lockCardIdentities, requireCardIdentityAvailable } from './card-identity.js';
import { requireDeskCommandAccess } from './device-control.js';
import { requestHash } from './security.js';
import type { PersonalDataServices } from './personal-data.js';
import { protectDeviceReason } from './device-reasons.js';
import { authorizeMovePreparation, moveCards, moveChanged, moveClock, movePreparationView, validateMoveTarget, type MovePrep, type MoveTx } from './device-move.js';
function mismatch():never{throw new ApiFailure(409,'COMMAND_RESULT_MISMATCH');}
function conflict():never{throw new ApiFailure(409,'COMMAND_RESULT_CONFLICT');}
export async function reconcileDeviceMove(db:MoveTx,prep:MovePrep,input:ReconcileDeviceMove,requestId:string,services?:PersonalDataServices){
 await validateMoveTarget(db,prep);const command=await db.selectFrom('device_command as c').innerJoin('device_move_command as m','m.command_id','c.id').selectAll('c').where('m.preparation_id','=',prep.id).where('c.id','=',input.commandId).executeTakeFirst();if(!command)throw new ApiFailure(404,'NOT_FOUND');
 const read=await db.selectFrom('device_command').selectAll().where('id','=',input.readCommandId).where('actor_id','=',prep.actor_id).executeTakeFirst();if(!read||read.kind!=='READ'||read.desk_id!==prep.desk_id||!read.claimed_at||!read.finished_at)mismatch();
 const raw=await db.selectFrom('device_command_result').selectAll().where('command_id','=',read.id).executeTakeFirst();if(!raw)mismatch();const result=DeviceCommandResultSchema.parse(raw.result);if(result.kind!=='READ')mismatch();
 const hasCard=read.state==='SUCCEEDED'&&result.outcome==='SUCCESS'&&result.card!==null,noCard=read.state==='FAILED'&&result.outcome==='FAILED'&&result.errorCode==='NO_CARD'&&result.card===null&&!(result.observations?.length);if(!hasCard&&!noCard)mismatch();
 if(result.card)await lockCardIdentities(db,{chipSerials:[result.card.chipSerial]});await authorizeMovePreparation(db,prep);
 if(result.card)for(const room of await db.selectFrom('room').select('building_id').where('lock_code','=',result.card.lockCode).execute())await requireDeskCommandAccess(db,prep.actor_id,prep.desk_id,room.building_id);
 await db.selectFrom('device_command').select('id').where('id','in',[command.id,read.id].sort()).orderBy('id').forUpdate().execute();
 const owned=await db.selectFrom('device_command_read_reconciliation').select('command_id').where('read_command_id','=',read.id).executeTakeFirst();if(owned&&owned.command_id!==command.id)conflict();
 const legacyHash=requestHash(input),hash=services?.fingerprintRequest(legacyHash)??legacyHash,previous=await db.selectFrom('device_move_reconciliation').selectAll().where('read_command_id','=',read.id).where('decision','=',input.decision).executeTakeFirst();if(previous){if(previous.command_id!==command.id||previous.request_hash!==hash&&previous.request_hash!==legacyHash)conflict();return movePreparationView(db,prep);}
 const current=await db.selectFrom('device_command').selectAll().where('id','=',command.id).executeTakeFirstOrThrow();if(current.state!=='UNKNOWN'&&current.business_state!=='REQUIRES_RECONCILIATION')moveChanged();
 const after=current.finished_at??current.unknown_after;if(!after||read.claimed_at<after)mismatch();
 if(await db.selectFrom('room_checkout_intent').select('id').where('room_id','=',prep.target_room_id).where('completed_at','is not',null).where(eb=>eb.or([eb('completed_at','>=',sql<Date>`(select claimed_at from device_command where id=${read.id}::uuid)`),...(input.decision==='REGISTER_CARD'?[eb('completed_at','>=',sql<Date>`(select claimed_at from device_command where id=${command.id}::uuid)`)]:[])])).executeTakeFirst())moveChanged();
 const payload=DeviceCommandPayloadSchema.parse(current.payload);if(payload.kind!=='ISSUE')mismatch();
 if(result.card&&(result.card.lockCode!==payload.lockCode||Date.parse(result.card.validFrom)<Date.parse(payload.validFrom)||Date.parse(result.card.validUntil)!==Date.parse(payload.validUntil)))mismatch();
 const facts=await db.selectFrom('device_command_card').selectAll().select([sql<Date>`lower(valid)`.as('valid_from'),sql<Date>`upper(valid)`.as('valid_until')]).where('command_id','=',command.id).execute();const all=await moveCards(db,prep.id),confirmed=all.filter(c=>c.command_id===command.id);let cardId:string|null=null,count=confirmed.length;
 if(input.decision==='REGISTER_CARD'){
  if(!hasCard||!result.card)mismatch();const card=result.card,known=facts.filter(f=>f.chip_serial===card.chipSerial);if(known.length>1||known.some(f=>f.voided_at||f.key_card_id||f.valid_from.valueOf()!==Date.parse(card.validFrom)||f.valid_until.valueOf()!==Date.parse(card.validUntil)))mismatch();
  const existing=all.find(c=>c.chip_serial===card.chipSerial);if(existing){if(existing.command_id!==command.id||existing.valid_from.valueOf()!==Date.parse(card.validFrom)||existing.valid_until.valueOf()!==Date.parse(card.validUntil)||existing.key_card_id)conflict();cardId=existing.id;}
  else{if(count>=payload.amount||all.length>=100)conflict();await requireCardIdentityAvailable(db,{chipSerial:card.chipSerial});cardId=randomUUID();await db.insertInto('device_move_card').values({id:cardId,preparation_id:prep.id,command_id:command.id,chip_serial:card.chipSerial,valid:`[${card.validFrom},${card.validUntil})`,observed_at:raw.reported_at,read_command_id:read.id}).execute();count++;}
  for(const fact of known)await db.insertInto('device_move_card_fact').values({card_id:cardId,command_id:command.id,ordinal:fact.ordinal}).onConflict(oc=>oc.columns(['command_id','ordinal']).doNothing()).execute();
 }else{
  const linked=await db.selectFrom('device_move_card_fact').select('ordinal').where('command_id','=',command.id).execute();if(facts.some(f=>!f.voided_at&&!linked.some(l=>l.ordinal===f.ordinal)))conflict();
  if(result.card&&!confirmed.some(c=>c.chip_serial===result.card!.chipSerial))conflict();if(input.acknowledgedUnverifiedCount!==Math.max(0,payload.amount-count))moveChanged();if(await db.selectFrom('device_move_reconciliation').select('id').where('command_id','=',command.id).where('decision','=','ALLOW_REISSUE').executeTakeFirst())conflict();
 }
 const protectedReason=protectDeviceReason(services,prep.actor_id,input.reason);
 if(!owned)await db.insertInto('device_command_read_reconciliation').values({read_command_id:read.id,command_id:command.id}).execute();await db.insertInto('device_move_reconciliation').values({id:randomUUID(),preparation_id:prep.id,command_id:command.id,read_command_id:read.id,decision:input.decision,card_id:cardId,request_hash:hash,reason:protectedReason.reference,confirmed_count:count,unverified_count:Math.max(0,payload.amount-count),created_at:await moveClock(db)}).execute();await db.insertInto('audit_event').values({id:protectedReason.eventId,actor_id:prep.actor_id,action:'device-move.reconciled',entity_type:'device_move_preparation',entity_id:prep.id,before_after:{commandId:command.id,readCommandId:read.id,decision:input.decision,confirmedCount:count,unverifiedCount:Math.max(0,payload.amount-count),...protectedReason.metadata},request_id:requestId}).execute();return movePreparationView(db,prep);
}
