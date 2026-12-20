import { expireDeviceCommandClaims } from './device-command-expiry.js';
import { configureDeviceResultTransaction, type DeviceResultApplyOptions } from './device-result-transaction.js';
import { MoveCommandContextSchema, validatePendingDeviceMove, applyDeviceMoveResult, deviceCommandRooms } from './device-move.js';
import { validatePendingRoomCheckout, applyRoomCheckoutResult, cancelPendingRoomCheckouts } from './room-checkout.js';
import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Selectable, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Database, DeviceCommandTable } from '@hms/db';
import { CreateDeviceCommandSchema, DeviceCommandOperationReceiptSchema, DeviceCommandRejectionSchema, createApiError, DeviceCommandPayloadSchema, DeviceCommandResultSchema, IdSchema, StaffDeviceCommandResponseSchema, capabilitiesForRoles, type CreateDeviceCommand } from '@hms/contracts';
import type { FastifyRequest } from 'fastify';
import { authenticate } from './authentication.js';
import { lockCardIdentities, requireCardIdentityAvailable } from './card-identity.js';
import { requireRoomDeviceFence } from './card-risk.js';
import { requireDeskCommandAccess } from './device-control.js';
import { ApiFailure } from './errors.js';
import { asJson, requireVersion } from './inventory-common.js';
import { idempotent, type Outcome } from './mutations.js';
import { dateInterval } from './reservation-common.js';
import { lockReservationRooms } from './reservation-locks.js';
import type { Runtime } from './runtime.js';
type Db = Kysely<Database>; type Tx = Transaction<Database>; type Command = Selectable<DeviceCommandTable>;
const issueContext = z.object({ kind:z.literal('ISSUE'), stayVersion:z.number().int(), during:z.string(), expiryLocalTime:z.string(), issueKind:z.enum(['NEW','COPY']) }).strict();
const disableContext = z.object({ kind:z.literal('DISABLE'), cardVersion:z.number().int(), chipSerial:z.string() }).strict();
async function clock(db:Db) { return (await sql<{now:Date}>`select clock_timestamp() as now`.execute(db)).rows[0]!.now; }
function changed():never { throw new ApiFailure(409,'COMMAND_TARGET_CHANGED'); }
function readLockCodes(result:z.infer<typeof DeviceCommandResultSchema>):string[] {
 if(result.kind!=='READ')return [];
 return [...new Set([...(result.card?[result.card.lockCode]:[]),...(result.observations??[]).flatMap(fact=>fact.lockCode===null?[]:[fact.lockCode])])];
}
async function roomDetails(db:Db,id:string) {
 const room=await db.selectFrom('room as r').innerJoin('building as b','b.id','r.building_id').select(['r.id','r.building_id','r.lock_code','r.archived_at','b.key_mode','b.archived_at as building_archived_at']).where('r.id','=',id).executeTakeFirst();
 if(!room)throw new ApiFailure(404,'NOT_FOUND');return room;
}
export function currentReissue(db:Db) {
 // Legacy decisions lack the report marker. Fail closed when their timestamps are indistinguishable.
 return db.selectFrom('device_command_reconciliation as r')
  .innerJoin('device_command as original','original.id','r.command_id')
  .select('r.command_id').where('r.decision','=','ALLOW_REISSUE')
  .where(eb=>eb.or([
   eb('original.finished_at','is',null),
   sql<boolean>`coalesce(r.after_report, r.created_at > original.finished_at)`,
  ]));
}
async function issueFacts(db:Tx,stayId:string,claimId?:string) {
 const stay=await db.selectFrom('room_stay').selectAll().where('id','=',stayId).forUpdate().executeTakeFirst();if(!stay)throw new ApiFailure(404,'NOT_FOUND');
 // Use the same PostgreSQL transaction timestamp as the command default, even if submission waited on a lock.
 const submittedAt=claimId
  ?sql<Date>`(select created_at from device_command where id=${claimId}::uuid)`
  :sql<Date>`transaction_timestamp()`;
 const decisions=db.selectFrom('device_command_reconciliation as r')
  .innerJoin('device_command as original','original.id','r.command_id')
  .select('r.id').where('original.room_stay_id','=',stayId).where('original.kind','=','ISSUE')
  .where('r.decision','=','ALLOW_REISSUE');
 if(await decisions.where('r.created_at','>=',submittedAt).executeTakeFirst())changed();
 // Reporting commits before binding, so even a FAILED batch may still have written cards.
 let issues=db.selectFrom('device_command').select(['state','business_state'])
  .where('room_stay_id','=',stayId).where('kind','=','ISSUE')
  .where(eb=>eb.or([
   eb('state','!=','PENDING'),
   eb.and([
    eb.exists(eb.selectFrom('device').select('id').whereRef('device.id','=','device_command.target_device_id').where('revoked_at','is',null)),
    eb.not(eb.exists(decisions.where('r.created_at','>=',sql<Date>`device_command.created_at`))),
   ]),
  ]));
 if(claimId)issues=issues.where('id','!=',claimId);
 const other=await issues.where(eb=>eb.or([
  eb('state','in',['PENDING','CLAIMED']),
  eb('business_state','=','PENDING'),
  eb.and([eb('state','=','UNKNOWN'),eb('finished_at','is not',null),eb('business_applied_at','is',null)]),
  eb.and([
   eb.or([eb('state','=','UNKNOWN'),eb('business_state','=','REQUIRES_RECONCILIATION')]),
   eb('id','not in',currentReissue(db).where('original.room_stay_id','=',stayId)),
  ]),
 ])).executeTakeFirst();
 if(other)throw new ApiFailure(409,other.state==='UNKNOWN'||other.business_state==='REQUIRES_RECONCILIATION'?'COMMAND_RESULT_UNKNOWN':'COMMAND_ISSUE_PENDING');
 const room=await roomDetails(db,stay.room_id);if(room.key_mode!=='DEVICE')throw new ApiFailure(409,'CARD_MODE_UNAVAILABLE');
 if(!stay.active||!['RESERVED','IN_HOUSE'].includes(stay.status)||room.archived_at||room.building_archived_at||!room.lock_code)changed();
 const settings=await db.selectFrom('stay_settings').select('card_expiry_local_time').where('singleton','=',true).forShare().executeTakeFirstOrThrow();
 const expiry=settings.card_expiry_local_time?.slice(0,5);if(!expiry)throw new ApiFailure(409,'CARD_EXPIRY_REQUIRED');
 const during=dateInterval(stay.during), validFrom=new Date(`${during.from}T00:00:00+08:00`).toISOString(),validUntil=new Date(`${during.to}T${expiry}:00+08:00`).toISOString();
 if(Date.parse(validUntil)<=(await clock(db)).valueOf())throw new ApiFailure(409,'CARD_VALIDITY_INVALID');
 // Successful physical facts count even if their subsequent business binding failed.
 const issued=await db.selectFrom('key_card').select('id').where('room_stay_id','=',stayId).executeTakeFirst();
 const physical=await db.selectFrom('device_command_card as c').innerJoin('device_command as d','d.id','c.command_id').select('c.command_id').where('d.room_stay_id','=',stayId).executeTakeFirst();
 return {stay,room,expiry,validFrom,validUntil,issueKind:issued||physical?'COPY' as const:'NEW' as const};
}
async function disableFacts(db:Db,cardId:string) {
 const card=await db.selectFrom('key_card').selectAll().where('id','=',cardId).executeTakeFirst();if(!card)throw new ApiFailure(404,'NOT_FOUND');
 const room=await roomDetails(db,card.room_id);if(room.key_mode!=='DEVICE')throw new ApiFailure(409,'CARD_MODE_UNAVAILABLE');
 if(!card.chip_serial||!['ISSUED','LOST'].includes(card.state))changed();return {card,room};
}
export async function deviceCommandView(db:Db,command:Command) {
 const result=await db.selectFrom('device_command_result').select('result').where('command_id','=',command.id).executeTakeFirst();
 if(result) {const codes=readLockCodes(DeviceCommandResultSchema.parse(result.result));if(codes.length){
  const rooms=await db.selectFrom('room').select('building_id').where('lock_code','in',codes).execute();for(const room of rooms)await requireDeskCommandAccess(db,command.actor_id,command.desk_id,room.building_id);
 }}
 const cards=await db.selectFrom('device_command_card').selectAll().select([sql<Date>`lower(valid)`.as('valid_from'),sql<Date>`upper(valid)`.as('valid_until')]).where('command_id','=',command.id).orderBy('ordinal').execute();
 const stay=command.room_stay_id?await db.selectFrom('room_stay').select(['reservation_id','version']).where('id','=',command.room_stay_id).executeTakeFirst():undefined;
 const reconciliations=await db.selectFrom('device_command_reconciliation').selectAll().where('command_id','=',command.id).orderBy('created_at').orderBy('id').execute();
 const payload=DeviceCommandPayloadSchema.parse(command.payload);const confirmed=new Set([...cards.map(c=>c.key_card_id),...reconciliations.map(r=>r.key_card_id)].filter((id):id is string=>id!==null));
 const allowedReissue=reconciliations.some(r=>r.decision==='ALLOW_REISSUE')&&
  !!await currentReissue(db).where('r.command_id','=',command.id).executeTakeFirst();
 return StaffDeviceCommandResponseSchema.parse({command:{reservationId:stay?.reservation_id??null,currentStayVersion:stay?.version??null,confirmedCardCount:confirmed.size,unverifiedCardCount:payload.kind==='ISSUE'?Math.max(0,payload.amount-confirmed.size):0,allowedReissue,reconciliations:reconciliations.map(r=>({id:r.id,readCommandId:r.read_command_id,decision:r.decision,keyCardId:r.key_card_id,confirmedCount:r.confirmed_count,unverifiedCount:r.unverified_count,createdAt:r.created_at.toISOString()})),id:command.id,deskId:command.desk_id,deviceId:command.target_device_id,roomId:command.room_id,roomStayId:command.room_stay_id,keyCardId:command.key_card_id,state:command.state,payload:command.payload,createdAt:command.created_at.toISOString(),claimedAt:command.claimed_at?.toISOString()??null,unknownAfter:command.unknown_after?.toISOString()??null,finishedAt:command.finished_at?.toISOString()??null,businessState:command.business_state,businessError:command.business_error,result:result?.result??null,cards:cards.map(c=>({ordinal:c.ordinal,chipSerial:c.chip_serial,validFrom:c.valid_from.toISOString(),validUntil:c.valid_until.toISOString(),keyCardId:c.key_card_id,voidedAt:c.voided_at?.toISOString()??null,bindingError:c.binding_error}))}});
}
/** Caller already holds the actor row. Room locks precede desk/device and command rows. */
export async function createDeviceCommand(db:Tx,actorId:string,input:CreateDeviceCommand,requestId:string) {
 const value=CreateDeviceCommandSchema.parse(input);let roomId:string|null=null,stayId:string|null=null,cardId:string|null=null;
 let payload:z.infer<typeof DeviceCommandPayloadSchema>={kind:'READ'};let context:object={kind:'READ'};
 if(value.kind==='ISSUE') { const initial=await db.selectFrom('room_stay').select('room_id').where('id','=',value.roomStayId).executeTakeFirst();if(!initial)throw new ApiFailure(404,'NOT_FOUND');roomId=initial.room_id;await lockReservationRooms(db,[roomId]);await requireRoomDeviceFence(db,[roomId]);await cancelPendingRoomCheckouts(db,[roomId]);
  const facts=await issueFacts(db,value.roomStayId);requireVersion(facts.stay.version,value.expectedStayVersion);if(facts.stay.room_id!==roomId)changed();
  stayId=facts.stay.id;payload={kind:'ISSUE',lockCode:facts.room.lock_code!,amount:value.amount,issueKind:facts.issueKind,validFrom:facts.validFrom,validUntil:facts.validUntil};context={kind:'ISSUE',stayVersion:facts.stay.version,during:facts.stay.during,expiryLocalTime:facts.expiry,issueKind:facts.issueKind};
 } else if(value.kind==='DISABLE') { const initial=await db.selectFrom('key_card').select('room_id').where('id','=',value.keyCardId).executeTakeFirst();if(!initial)throw new ApiFailure(404,'NOT_FOUND');roomId=initial.room_id;await lockReservationRooms(db,[roomId]);await requireRoomDeviceFence(db,[roomId]);
  const facts=await disableFacts(db,value.keyCardId);requireVersion(facts.card.version,value.expectedCardVersion);cardId=facts.card.id;stayId=facts.card.room_stay_id;payload={kind:'DISABLE',chipSerial:facts.card.chip_serial!};context={kind:'DISABLE',cardVersion:facts.card.version,chipSerial:facts.card.chip_serial!};
 }
 const room=roomId?await roomDetails(db,roomId):null;await requireDeskCommandAccess(db,actorId,value.deskId,room?.building_id);
 const device=await db.selectFrom('device').selectAll().where('desk_id','=',value.deskId).where('revoked_at','is',null).forShare().executeTakeFirst(),now=await clock(db);
 if(!device||device.adapter_state!=='READY'||!device.last_seen_at||device.last_seen_at>now||now.valueOf()-device.last_seen_at.valueOf()>60000)throw new ApiFailure(409,'DEVICE_NOT_READY');
 const id=randomUUID();await db.insertInto('device_command').values({id,actor_id:actorId,desk_id:value.deskId,target_device_id:device.id,room_id:roomId,room_stay_id:stayId,key_card_id:cardId,kind:value.kind,payload:asJson(payload),context:asJson(context)}).execute();
 await db.insertInto('audit_event').values({actor_id:actorId,action:'device-command.created',entity_type:'device_command',entity_id:id,before_after:{kind:value.kind,deskId:value.deskId,roomId,stayId,cardId,amount:payload.kind==='ISSUE'?payload.amount:null},request_id:requestId}).execute();
 return deviceCommandView(db,await db.selectFrom('device_command').selectAll().where('id','=',id).executeTakeFirstOrThrow());
}
/** Room locks serialize issuance with stay changes and business binding. */
export async function validatePendingDeviceCommand(db:Tx,command:Command):Promise<void> {
 if(command.kind==='CHECKOUT')return validatePendingRoomCheckout(db,command);
 if(MoveCommandContextSchema.safeParse(command.context).success)return validatePendingDeviceMove(db,command);
 const payload=DeviceCommandPayloadSchema.parse(command.payload);const room=command.room_id?await roomDetails(db,command.room_id):null;
 if(command.kind==='ISSUE'&&payload.kind==='ISSUE') { const context=issueContext.safeParse(command.context);if(!context.success||!command.room_stay_id)changed();const facts=await issueFacts(db,command.room_stay_id,command.id);
  if(facts.stay.room_id!==command.room_id||facts.stay.version!==context.data.stayVersion||facts.stay.during!==context.data.during||facts.expiry!==context.data.expiryLocalTime||facts.room.lock_code!==payload.lockCode||facts.issueKind!==payload.issueKind||facts.validFrom!==payload.validFrom||facts.validUntil!==payload.validUntil)changed();
  await requireRoomDeviceFence(db,[facts.room.id]);await cancelPendingRoomCheckouts(db,[facts.room.id]);
 } else if(command.kind==='DISABLE'&&payload.kind==='DISABLE') {const context=disableContext.safeParse(command.context);if(!context.success||!command.key_card_id)changed();const facts=await disableFacts(db,command.key_card_id);
  if(facts.card.version!==context.data.cardVersion||facts.card.room_id!==command.room_id||facts.card.room_stay_id!==command.room_stay_id||facts.card.chip_serial!==payload.chipSerial||context.data.chipSerial!==payload.chipSerial)changed();await requireRoomDeviceFence(db,[facts.room.id]);
 } else if(command.kind!=='READ'||payload.kind!=='READ')changed();
 await requireDeskCommandAccess(db,command.actor_id,command.desk_id,room?.building_id);
}
export async function authorizeOwnDeviceCommand(db:Tx,actorId:string,id:string) {
 const command=await db.selectFrom('device_command').selectAll().where('id','=',id).where('actor_id','=',actorId).executeTakeFirst();if(!command)throw new ApiFailure(404,'NOT_FOUND');
 const rooms=await deviceCommandRooms(db,command);const read=command.kind==='READ'?await db.selectFrom('device_command_result').select('result').where('command_id','=',id).executeTakeFirst():undefined;
 const result=read?DeviceCommandResultSchema.parse(read.result):null;
 const codes=result?readLockCodes(result):[];if(codes.length) { const matches=await db.selectFrom('room').select('id').where('lock_code','in',codes).execute();rooms.push(...matches.map(r=>r.id)); }
 if(rooms.length)await lockReservationRooms(db,rooms);await requireDeskCommandAccess(db,actorId,command.desk_id);
 for(const roomId of rooms)await requireDeskCommandAccess(db,actorId,command.desk_id,(await roomDetails(db,roomId)).building_id);
 return command;
}
export async function readOwnDeviceCommand(db:Db,actorId:string,id:string) {
 return db.transaction().execute(async tx=>{await tx.selectFrom('staff').select('id').where('id','=',actorId).forShare().execute();await authorizeOwnDeviceCommand(tx,actorId,id);
  const command=await tx.selectFrom('device_command').selectAll().where('id','=',id).forUpdate().executeTakeFirstOrThrow();if(command.state==='CLAIMED')await expireDeviceCommandClaims(tx,{commandIds:[id]});
  return deviceCommandView(tx,await tx.selectFrom('device_command').selectAll().where('id','=',id).executeTakeFirstOrThrow());});
}
async function authorizeReceipt(db:Tx,actorId:string,response:unknown) {
 const success=StaffDeviceCommandResponseSchema.safeParse(response);if(success.success){await authorizeOwnDeviceCommand(db,actorId,success.data.command.id);return;}
 const scope=DeviceCommandRejectionSchema.parse(response).details.commandScope;
 if(scope.roomId)await lockReservationRooms(db,[scope.roomId]);await requireDeskCommandAccess(db,actorId,scope.deskId,scope.roomId?(await roomDetails(db,scope.roomId)).building_id:undefined);
}
export async function deviceCommandWrite(runtime:Runtime,request:FastifyRequest,input:CreateDeviceCommand):Promise<Outcome> {
 if(!request.actor)throw new ApiFailure(401,'AUTH_REQUIRED');const actorId=request.actor.id,key=request.headers['idempotency-key'];if(!IdSchema.safeParse(key).success)throw new ApiFailure(400,'IDEMPOTENCY_REQUIRED');
 return runtime.db.transaction().execute(async db=>{await db.selectFrom('staff').select('id').where('id','=',actorId).forUpdate().execute();const actor=await authenticate(db,request);if(!capabilitiesForRoles(actor.roles).includes('devices.commands'))throw new ApiFailure(403,'FORBIDDEN');
  const reused=await db.selectFrom('idempotency').select('operation').where('actor_id','=',actorId).where('key','=',key as string).where('operation','!=','device-command.created').executeTakeFirst();if(reused)throw new ApiFailure(409,'IDEMPOTENCY_CONFLICT');
  const prior=await db.selectFrom('idempotency').select('response').where('actor_id','=',actorId).where('operation','=','device-command.created').where('key','=',key as string).executeTakeFirst();
  let roomId:string|null=null;
  if(prior)await authorizeReceipt(db,actorId,prior.response);
  else {
   if(input.kind==='ISSUE')roomId=(await db.selectFrom('room_stay').select('room_id').where('id','=',input.roomStayId).executeTakeFirst())?.room_id??null;
   if(input.kind==='DISABLE')roomId=(await db.selectFrom('key_card').select('room_id').where('id','=',input.keyCardId).executeTakeFirst())?.room_id??null;
   if(roomId)await lockReservationRooms(db,[roomId]);await requireDeskCommandAccess(db,actorId,input.deskId,roomId?(await roomDetails(db,roomId)).building_id:undefined);
  }
  return idempotent(db,actorId,'device-command.created',key as string,input,async()=>{
   await sql`savepoint device_command_write`.execute(db);
   try { const result=await createDeviceCommand(db,actorId,input,request.id);await sql`set constraints all immediate`.execute(db);await sql`release savepoint device_command_write`.execute(db);return {status:201,body:asJson(result)}; }
   catch(error) {if(!(error instanceof ApiFailure))throw error;await sql`rollback to savepoint device_command_write`.execute(db);await sql`release savepoint device_command_write`.execute(db);
    await db.insertInto('audit_event').values({actor_id:actorId,action:'device.command.rejected',entity_type:'device_desk',entity_id:input.deskId,before_after:{kind:input.kind,errorCode:error.code,roomId},request_id:request.id}).execute();
    return {status:error.status,body:asJson(DeviceCommandRejectionSchema.parse(createApiError(error.code,request.id,{commandScope:{deskId:input.deskId,roomId}})))};
   }
  });});
}
export async function deviceCommandReceipt(runtime:Runtime,request:FastifyRequest,key:string) {
 if(!request.actor)throw new ApiFailure(401,'AUTH_REQUIRED');const actorId=request.actor.id;
 return runtime.db.transaction().execute(async db=>{await db.selectFrom('staff').select('id').where('id','=',actorId).forShare().execute();const actor=await authenticate(db,request);if(!capabilitiesForRoles(actor.roles).includes('devices.commands'))throw new ApiFailure(403,'FORBIDDEN');
  const row=await db.selectFrom('idempotency').select(['response','status_code']).where('actor_id','=',actorId).where('operation','like','device-command.%').where('key','=',key).executeTakeFirst();if(!row)return DeviceCommandOperationReceiptSchema.parse({state:'NOT_FOUND'});
  await authorizeReceipt(db,actorId,row.response);return DeviceCommandOperationReceiptSchema.parse({state:'COMPLETED',status:row.status_code,body:row.response});});
}
/** Physical facts commit in the broker first. Business binding never rewrites or deletes them. */
export async function applyDeviceCommandResult(db:Db,commandId:string,options:DeviceResultApplyOptions={}):Promise<void> {
 const initial=await db.selectFrom('device_command').selectAll().where('id','=',commandId).executeTakeFirst();if(!initial)return;if(initial.kind==='CHECKOUT')return applyRoomCheckoutResult(db,commandId,options);if(MoveCommandContextSchema.safeParse(initial.context).success)return applyDeviceMoveResult(db,commandId,options);
 await db.transaction().execute(async tx=>{
  await configureDeviceResultTransaction(tx,options);
  await tx.selectFrom('staff').select('id').where('id','=',initial.actor_id).forShare().execute();if(initial.room_id)await lockReservationRooms(tx,[initial.room_id]);
  const stay=initial.room_stay_id?await tx.selectFrom('room_stay').selectAll().where('id','=',initial.room_stay_id).executeTakeFirst():undefined;
  if(stay){await tx.selectFrom('reservation').select('id').where('id','=',stay.reservation_id).forUpdate().execute();await tx.selectFrom('room_stay').select('id').where('id','=',stay.id).forUpdate().execute();}
  const cards=initial.room_stay_id?await tx.selectFrom('key_card').selectAll().where('room_stay_id','=',initial.room_stay_id).orderBy('id').forUpdate().execute():[];
  const physical=await tx.selectFrom('device_command_card').selectAll().select([sql<Date>`lower(valid)`.as('valid_from'),sql<Date>`upper(valid)`.as('valid_until')]).where('command_id','=',commandId).orderBy('ordinal').execute();
  await lockCardIdentities(tx,{chipSerials:physical.map(c=>c.chip_serial)});
  // Desk authorization is stable before the command lock; result recording never needs actor/reservation locks.
  let error:string|null=null;try{await requireDeskCommandAccess(tx,initial.actor_id,initial.desk_id,initial.room_id?(await roomDetails(tx,initial.room_id)).building_id:undefined);}catch(e){if(!(e instanceof ApiFailure))throw e;error=e.code;}
  const command=await tx.selectFrom('device_command').selectAll().where('id','=',commandId).forUpdate().executeTakeFirstOrThrow();if(command.business_applied_at!==null)return;
  const raw=await tx.selectFrom('device_command_result').select(['result','reported_at']).where('command_id','=',commandId).executeTakeFirst();if(!raw)return;
  const result=DeviceCommandResultSchema.parse(raw.result),payload=DeviceCommandPayloadSchema.parse(command.payload);let changedCards=0;
  if(command.kind==='READ'){await tx.updateTable('device_command').set({business_state:'NO_CHANGE',business_applied_at:await clock(tx)}).where('id','=',commandId).execute();return;}
  if(result.kind==='ISSUE'&&payload.kind==='ISSUE') {
   const context=issueContext.safeParse(command.context);if(!context.success||!stay||!stay.active||stay.version!==context.data.stayVersion||stay.during!==context.data.during||stay.room_id!==command.room_id)error??='COMMAND_TARGET_CHANGED';
   const room=command.room_id?await roomDetails(tx,command.room_id):null;
   const settings=await tx.selectFrom('stay_settings').select('card_expiry_local_time').where('singleton','=',true).forShare().executeTakeFirstOrThrow();
   if(!room||room.key_mode!=='DEVICE'||room.lock_code!==payload.lockCode||room.archived_at||room.building_archived_at||settings.card_expiry_local_time?.slice(0,5)!==(context.success?context.data.expiryLocalTime:null))error??='COMMAND_TARGET_CHANGED';
   const targetError=error;const counts=new Map<string,number>();for(const c of physical)counts.set(c.chip_serial,(counts.get(c.chip_serial)??0)+1);
   for(const fact of physical) {
    if(fact.key_card_id||fact.voided_at)continue;let bindingError=targetError;
    if(physical.length>payload.amount||counts.get(fact.chip_serial)!==1||fact.valid_from.valueOf()<Date.parse(payload.validFrom)||fact.valid_until.valueOf()>Date.parse(payload.validUntil))bindingError??='COMMAND_RESULT_MISMATCH';
    if(!bindingError){try{await requireCardIdentityAvailable(tx,{chipSerial:fact.chip_serial});}catch(e){if(!(e instanceof ApiFailure))throw e;bindingError=e.code;}}
    if(bindingError){await tx.updateTable('device_command_card').set({binding_error:bindingError}).where('command_id','=',commandId).where('ordinal','=',fact.ordinal).execute();error??=bindingError;continue;}
    const cardId=randomUUID();await tx.insertInto('key_card').values({id:cardId,room_stay_id:command.room_stay_id!,room_id:command.room_id!,lock_code_snapshot:payload.lockCode,valid:fact.valid,issue_kind:payload.issueKind,source:'DEVICE',chip_serial:fact.chip_serial,issued_by:command.actor_id,issued_at:raw.reported_at}).execute();
    await tx.insertInto('key_card_event').values({id:randomUUID(),key_card_id:cardId,type:'DEVICE_ISSUED',actor_id:command.actor_id,occurred_at:raw.reported_at,details:{commandId,ordinal:fact.ordinal,issueKind:payload.issueKind}}).execute();
    await tx.updateTable('device_command_card').set({key_card_id:cardId,binding_error:null}).where('command_id','=',commandId).where('ordinal','=',fact.ordinal).execute();changedCards++;
   }
  } else if(result.kind==='DISABLE'&&payload.kind==='DISABLE'&&result.outcome==='SUCCESS') {
   const context=disableContext.safeParse(command.context),card=cards.find(c=>c.id===command.key_card_id),room=command.room_id?await roomDetails(tx,command.room_id):null;
   if(!context.success||!card||card.version!==context.data.cardVersion||card.chip_serial!==payload.chipSerial||result.chipSerial!==payload.chipSerial||!['ISSUED','LOST'].includes(card.state)||room?.key_mode!=='DEVICE')error??='COMMAND_TARGET_CHANGED';
   if(!error&&card){await tx.updateTable('key_card').set({state:'RETURNED',version:sql<number>`version+1`,updated_at:raw.reported_at}).where('id','=',card.id).execute();await tx.insertInto('key_card_event').values({id:randomUUID(),key_card_id:card.id,type:'DEVICE_RETURNED',actor_id:command.actor_id,occurred_at:raw.reported_at,details:{commandId}}).execute();changedCards++;}
  }
  if(changedCards&&stay){await tx.updateTable('room_stay').set({version:sql<number>`version+1`,updated_at:raw.reported_at}).where('id','=',stay.id).execute();await tx.updateTable('reservation').set({version:sql<number>`version+1`,updated_at:raw.reported_at}).where('id','=',stay.reservation_id).execute();}
  const state=error||command.state==='UNKNOWN'?'REQUIRES_RECONCILIATION':changedCards||physical.some(c=>c.key_card_id)?'APPLIED':'NO_CHANGE';
  await tx.updateTable('device_command').set({business_state:state,business_applied_at:await clock(tx),business_error:error??(command.state==='UNKNOWN'?'COMMAND_RESULT_UNKNOWN':null)}).where('id','=',commandId).execute();
  await tx.insertInto('audit_event').values({actor_id:command.actor_id,action:'device.command.applied',entity_type:'device_command',entity_id:commandId,before_after:{businessState:state,boundCount:changedCards,errorCode:error},request_id:commandId}).execute();
 });
}
