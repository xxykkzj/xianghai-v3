import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { deviceReasonTestConfig, deviceReasonTestServices } from './device-reason-test-services.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { sql } from 'kysely';
import { createDatabase } from '@hms/db';
import { DeskResponseSchema, type CreateDeviceCommand } from '@hms/contracts';
import { createDesk, pairDevice, heartbeatDevice, revokeDevice, updateDesk } from '../device-control.js';
import { createDeviceCommand, applyDeviceCommandResult, readOwnDeviceCommand } from '../device-command-business.js';
import { claimCommandOnce, recordDeviceCommandResult } from '../device-command-broker.js';
import { digest, requestHash } from '../security.js';
import { reconcileDeviceCommand } from '../device-command-reconciliation.js';
import { confirmRoomCheckout, previewRoomCheckout } from '../room-checkout.js';
import { checkInStays } from '../stay-operations.js';
import { createDevelopmentApplication } from '../dev-application.js';
let handle: ReturnType<typeof createDatabase>;
const actor = '00000000-0000-4000-8000-000000000002', admin = '00000000-0000-4000-8000-000000000001';
let originalExpiry: string | null;
beforeAll(async () => { handle = createDatabase(inject('databaseUrl')); originalExpiry = (await handle.db.selectFrom('stay_settings').select('card_expiry_local_time').executeTakeFirstOrThrow()).card_expiry_local_time; await handle.db.updateTable('stay_settings').set({card_expiry_local_time:'12:00:00'}).execute(); });
afterAll(async () => { if(handle) { await handle.db.updateTable('stay_settings').set({card_expiry_local_time:originalExpiry}).execute(); await handle.destroy(); } });
async function fixture() {
 const building=randomUUID(),floor=randomUUID(),type=randomUUID(),room=randomUUID(),reservation=randomUUID(),stay=randomUUID(),bed=randomUUID();
 await handle.db.transaction().execute(async db=>{
  await db.insertInto('building').values({id:building,name:syntheticLabel(building),key_mode:'MANUAL'}).execute();
  await db.insertInto('floor').values({id:floor,building_id:building,name:syntheticLabel(floor)}).execute();
  await db.insertInto('room_type').values({id:type,name:syntheticLabel(type),default_bed_count:1,gender_policy:'ANY'}).execute();
  await db.insertInto('room').values({id:room,building_id:building,floor_id:floor,room_type_id:type,number:'合成命令房',kind:'GUEST',lock_code:room}).execute();
  await db.insertInto('bed').values({id:bed,room_id:room,label:'合成床'}).execute();
  await db.updateTable('building').set({key_mode:'DEVICE'}).where('id','=',building).execute();
  await db.insertInto('reservation').values({id:reservation,reference:reservation,source:'FRONT_DESK',mode:'ROOM_BLOCK',during:'[2099-06-01,2099-06-04)',created_by:actor}).execute();
  await db.insertInto('room_stay').values({id:stay,reservation_id:reservation,room_id:room,during:'[2099-06-01,2099-06-04)',exclusive:true,gender_key:'MALE'}).execute();
  await db.insertInto('bed_hold').values({id:randomUUID(),room_stay_id:stay,room_id:room,bed_id:bed,during:'[2099-06-01,2099-06-04)',active:true}).execute();
 });
 return {building,room,stay,reservation,...await pairedDesk(building)};
}
async function pairedDesk(building:string,staffId=actor) {
 const desk=DeskResponseSchema.parse((await handle.db.transaction().execute(db=>createDesk(db,admin,{name:syntheticLabel(),buildingIds:[building],staffIds:[staffId]}))).body).desk;
 const code=randomBytes(32).toString('base64url'),secret=randomBytes(32).toString('base64url');
 await handle.db.insertInto('device_pairing').values({id:randomUUID(),desk_id:desk.id,created_by:admin,code_digest:digest(`device-pairing:v1:${code}`),created_at:sql<Date>`statement_timestamp()`,expires_at:sql<Date>`statement_timestamp()+interval '10 minutes'`}).execute();
 const {device}=await handle.db.transaction().execute(db=>pairDevice(db,{pairingCode:code,clientSecret:secret,programVersion:'0.8.0'},randomUUID()));
 const authorization=`Device ${device.id}.${secret}`;
 await handle.db.transaction().execute(db=>heartbeatDevice(db,authorization,randomUUID(),{programVersion:'0.8.0',adapterState:'READY',executingCommandId:null}));
 return {desk,device,authorization};
}
const create=(input:CreateDeviceCommand,who=actor)=>handle.db.transaction().execute(async db=>{await db.selectFrom('staff').select('id').where('id','=',who).forUpdate().execute();return createDeviceCommand(db,who,input,randomUUID());});
const issue=(f:Awaited<ReturnType<typeof fixture>>,amount=3,version=1)=>create({kind:'ISSUE',deskId:f.desk.id,roomStayId:f.stay,expectedStayVersion:version,amount});
const report=async(f:Awaited<ReturnType<typeof fixture>>,id:string,cards:{chipSerial:string;validFrom:string;validUntil:string}[],outcome:'SUCCESS'|'FAILED'|'UNKNOWN'='SUCCESS')=>{await recordDeviceCommandResult(handle.db,f.authorization,id,randomUUID(),{kind:'ISSUE',outcome,errorCode:outcome==='SUCCESS'?null:outcome==='FAILED'?'NO_CARD':'NETWORK_TIMEOUT',cards});await applyDeviceCommandResult(handle.db,id);};
const physical=(chipSerial=randomUUID())=>({chipSerial,validFrom:'2099-05-31T16:00:00.000Z',validUntil:'2099-06-04T04:00:00.000Z'});
describe('KEY-04 KEY-06 KEY-07 KEY-08 DEV-05 device command business with PostgreSQL',()=>{
 it('server freezes the whole first batch NEW and planned local expiry; partial success binds each card once and the next batch is COPY',async()=>{
  const f=await fixture(),command=await issue(f);expect(command.command.payload).toEqual({kind:'ISSUE',lockCode:f.room,amount:3,issueKind:'NEW',validFrom:'2099-05-31T16:00:00.000Z',validUntil:'2099-06-04T04:00:00.000Z'});expect(command.command.state).toBe('PENDING');
  expect((await claimCommandOnce(handle.db,f.authorization,randomUUID(),true)).command?.id).toBe(command.command.id);
  await report(f,command.command.id,[physical(),physical()],'FAILED');await applyDeviceCommandResult(handle.db,command.command.id);
  const cards=await handle.db.selectFrom('key_card').selectAll().where('room_stay_id','=',f.stay).execute();expect(cards).toHaveLength(2);expect(cards.every(c=>c.state==='ISSUED'&&c.issue_kind==='NEW'&&c.source==='DEVICE')).toBe(true);
  const version=(await handle.db.selectFrom('room_stay').select('version').where('id','=',f.stay).executeTakeFirstOrThrow()).version;
  expect((await issue(f,1,version)).command.payload).toMatchObject({issueKind:'COPY',amount:1});
 });
 it('mode, missing expiry, stale version, unassigned administrator and wrong-building desk fail before any physical command',async()=>{
  const f=await fixture();await expect(create({kind:'READ',deskId:f.desk.id},admin)).rejects.toMatchObject({code:'DEVICE_DESK_FORBIDDEN'});
  await expect(issue(f,1,2)).rejects.toMatchObject({code:'STALE_VERSION'});
  await handle.db.updateTable('stay_settings').set({card_expiry_local_time:null}).execute();try{await expect(issue(f)).rejects.toMatchObject({code:'CARD_EXPIRY_REQUIRED'});}finally{await handle.db.updateTable('stay_settings').set({card_expiry_local_time:'12:00:00'}).execute();}
  await handle.db.updateTable('building').set({key_mode:'MANUAL'}).where('id','=',f.building).execute();await expect(issue(f)).rejects.toMatchObject({code:'CARD_MODE_UNAVAILABLE'});
  expect(await handle.db.selectFrom('device_command').select('id').where('room_id','=',f.room).execute()).toHaveLength(0);
 });
 it('a pending intent is cancelled when the target changes; a late physical result instead survives unbound for reconciliation',async()=>{
  const f=await fixture(),pending=await issue(f,1);await handle.db.updateTable('room_stay').set({version:2}).where('id','=',f.stay).execute();expect((await claimCommandOnce(handle.db,f.authorization,randomUUID(),true)).command).toBeNull();
  expect((await handle.db.selectFrom('device_command').select('state').where('id','=',pending.command.id).executeTakeFirstOrThrow()).state).toBe('FAILED');
  const late=await issue(f,1,2);await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);await handle.db.updateTable('room_stay').set({version:3}).where('id','=',f.stay).execute();await report(f,late.command.id,[physical()]);
  const result=await readOwnDeviceCommand(handle.db,actor,late.command.id);expect(result.command.businessState).toBe('REQUIRES_RECONCILIATION');expect(result.command.cards).toHaveLength(1);expect(result.command.cards[0]!.keyCardId).toBeNull();expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id','=',f.stay).execute()).toHaveLength(0);
  await expect(issue(f,1,3)).rejects.toMatchObject({code:'COMMAND_RESULT_UNKNOWN'});
 });
 it('DISABLE returns only the accurate physical card and never issues whole-room CHECKOUT',async()=>{
  const f=await fixture(),first=await issue(f,2);await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);await report(f,first.command.id,[physical(),physical()]);
  const cards=await handle.db.selectFrom('key_card').selectAll().where('room_stay_id','=',f.stay).orderBy('id').execute(),target=cards[0]!;
  const disable=await create({kind:'DISABLE',deskId:f.desk.id,keyCardId:target.id,expectedCardVersion:target.version});expect(disable.command.payload).toEqual({kind:'DISABLE',chipSerial:target.chip_serial});
  await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);await recordDeviceCommandResult(handle.db,f.authorization,disable.command.id,randomUUID(),{kind:'DISABLE',outcome:'SUCCESS',errorCode:null,chipSerial:target.chip_serial});await applyDeviceCommandResult(handle.db,disable.command.id);
  expect((await handle.db.selectFrom('key_card').select('state').where('id','=',target.id).executeTakeFirstOrThrow()).state).toBe('RETURNED');expect((await handle.db.selectFrom('key_card').select('state').where('id','=',cards[1]!.id).executeTakeFirstOrThrow()).state).toBe('ISSUED');
  expect(await handle.db.selectFrom('device_command').select('id').where('room_id','=',f.room).where('kind','=','CHECKOUT').execute()).toHaveLength(0);
 });
 it('KEY-08 a failed pre-read leaves both cards issued and never queues another disable',async()=>{
  const f=await fixture(),first=await issue(f,2);
  await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);
  await report(f,first.command.id,[physical(),physical()]);
  const [target]=await handle.db.selectFrom('key_card').selectAll().where('room_stay_id','=',f.stay).execute();
  const disable=await create({kind:'DISABLE',deskId:f.desk.id,keyCardId:target!.id,expectedCardVersion:target!.version});
  const lease=await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);
  expect(lease.command?.payload).toEqual({kind:'DISABLE',chipSerial:target!.chip_serial});
  const result={kind:'DISABLE',outcome:'FAILED',errorCode:'CARD_MISMATCH',chipSerial:null};
  await recordDeviceCommandResult(handle.db,f.authorization,disable.command.id,randomUUID(),result);
  await applyDeviceCommandResult(handle.db,disable.command.id);
  expect((await readOwnDeviceCommand(handle.db,actor,disable.command.id)).command).toMatchObject({state:'FAILED',businessState:'NO_CHANGE',result});
  expect(await handle.db.selectFrom('key_card').select('state').where('room_stay_id','=',f.stay).execute()).toEqual([{state:'ISSUED'},{state:'ISSUED'}]);
  expect((await claimCommandOnce(handle.db,f.authorization,randomUUID(),true)).command).toBeNull();
 });
 it('READ is only visible to its author with current desk authority, including after a successful physical report',async()=>{
  const f=await fixture(),read=await create({kind:'READ',deskId:f.desk.id});await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);
  await recordDeviceCommandResult(handle.db,f.authorization,read.command.id,randomUUID(),{kind:'READ',outcome:'SUCCESS',errorCode:null,card:{...physical(),lockCode:f.room}});
  expect((await readOwnDeviceCommand(handle.db,actor,read.command.id)).command.result).toMatchObject({kind:'READ',outcome:'SUCCESS'});
  await expect(readOwnDeviceCommand(handle.db,admin,read.command.id)).rejects.toMatchObject({code:'NOT_FOUND'});
  await handle.db.deleteFrom('device_desk_staff').where('desk_id','=',f.desk.id).execute();await expect(readOwnDeviceCommand(handle.db,actor,read.command.id)).rejects.toMatchObject({code:'DEVICE_DESK_FORBIDDEN'});
 });
});

describe('KEY-02 KEY-05 physical evidence conflicts and unknown outcomes',()=>{
 it('one occupied chip cannot hide another reliable card in a partial batch; retries never insert duplicate cards/events',async()=>{
  const first=await fixture(),old=await issue(first,1),chip=randomUUID();await claimCommandOnce(handle.db,first.authorization,randomUUID(),true);await report(first,old.command.id,[physical(chip)]);
  const second=await fixture(),current=await issue(second,2),free=randomUUID();await claimCommandOnce(handle.db,second.authorization,randomUUID(),true);await report(second,current.command.id,[physical(chip),physical(free)]);
  const before=await readOwnDeviceCommand(handle.db,actor,current.command.id);expect(before.command.businessState).toBe('REQUIRES_RECONCILIATION');expect(before.command.cards.map(c=>Boolean(c.keyCardId))).toEqual([false,true]);expect(before.command.cards[0]!.bindingError).toBe('CARD_IDENTITY_CONFLICT');
  await applyDeviceCommandResult(handle.db,current.command.id);const after=await readOwnDeviceCommand(handle.db,actor,current.command.id);expect(after).toEqual(before);
  expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id','=',second.stay).execute()).toHaveLength(1);expect(await handle.db.selectFrom('audit_event').select('id').where('entity_id','=',current.command.id).where('action','=','device.command.applied').execute()).toHaveLength(1);
 });
 it('unknown issuance forbids another write, allows a readback command, and remains immutable without inventing success',async()=>{
  const f=await fixture(),command=await issue(f,1);await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);await report(f,command.command.id,[],'UNKNOWN');
  await expect(issue(f,1)).rejects.toMatchObject({code:'COMMAND_RESULT_UNKNOWN'});expect((await create({kind:'READ',deskId:f.desk.id})).command.state).toBe('PENDING');
  expect((await readOwnDeviceCommand(handle.db,actor,command.command.id)).command).toMatchObject({state:'UNKNOWN',businessState:'REQUIRES_RECONCILIATION',cards:[]});
 });
 it('configuration changes and revoked actor assignments after lease retain physical cards as unbound risk',async()=>{
  const f=await fixture(),command=await issue(f,1);await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);await handle.db.updateTable('building').set({key_mode:'MANUAL'}).where('id','=',f.building).execute();
  await report(f,command.command.id,[physical()]);const result=await readOwnDeviceCommand(handle.db,actor,command.command.id);expect(result.command).toMatchObject({businessState:'REQUIRES_RECONCILIATION'});expect(result.command.cards[0]).toMatchObject({keyCardId:null,bindingError:'COMMAND_TARGET_CHANGED'});
 });
 it('duplicate chips in a single physical batch remain distinct immutable facts and never create two active bindings',async()=>{
  const f=await fixture(),command=await issue(f,2),chip=randomUUID();await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);await report(f,command.command.id,[physical(chip),physical(chip)],'FAILED');
  const value=await readOwnDeviceCommand(handle.db,actor,command.command.id);expect(value.command.state).toBe('UNKNOWN');expect(value.command.cards).toHaveLength(2);expect(value.command.cards.every(c=>c.keyCardId===null&&c.bindingError==='COMMAND_RESULT_MISMATCH')).toBe(true);
 });
 it('the exact disable intent cannot mark a changed card returned when a late hardware report arrives',async()=>{
  const f=await fixture(),command=await issue(f,1);await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);await report(f,command.command.id,[physical()]);
  const card=await handle.db.selectFrom('key_card').selectAll().where('room_stay_id','=',f.stay).executeTakeFirstOrThrow();
  const disable=await create({kind:'DISABLE',deskId:f.desk.id,keyCardId:card.id,expectedCardVersion:card.version});await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);
  await handle.db.updateTable('key_card').set({version:sql<number>`version+1`}).where('id','=',card.id).execute();await recordDeviceCommandResult(handle.db,f.authorization,disable.command.id,randomUUID(),{kind:'DISABLE',outcome:'SUCCESS',errorCode:null,chipSerial:card.chip_serial});await applyDeviceCommandResult(handle.db,disable.command.id);
  expect((await readOwnDeviceCommand(handle.db,actor,disable.command.id)).command.businessState).toBe('REQUIRES_RECONCILIATION');expect((await handle.db.selectFrom('key_card').select('state').where('id','=',card.id).executeTakeFirstOrThrow()).state).toBe('ISSUED');
 });
});

describe('DEV-05 KEY-04 employee HTTP command authentication and durable receipts',()=>{
 let application:Awaited<ReturnType<typeof createDevelopmentApplication>>;
 const origin='http://127.0.0.1:5173';let cookie:string,csrf:string;
 beforeAll(async()=>{application=await createDevelopmentApplication({personalData:deviceReasonTestConfig,connectionString:inject('databaseUrl'),origin,secureCookies:false,developmentKey:'synthetic-m8-command-http-session-key-only'});const response=await application.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId:actor}});expect(response.statusCode).toBe(201);cookie=response.cookies.map(c=>`${c.name}=${c.value}`).join('; ');csrf=response.json<{csrfToken:string}>().csrfToken;});
 afterAll(async()=>application?.close());
 const send=(body:object,key=randomUUID())=>application.app.inject({method:'POST',url:'/api/device-commands',payload:body,headers:{origin,cookie,'x-csrf-token':csrf,'idempotency-key':key}});
 it('lost create response recovers the same safe receipt; body conflict cannot create another operation and assignment loss blocks replay',async()=>{
  const f=await fixture(),key=randomUUID(),body={kind:'READ',deskId:f.desk.id};const first=await send(body,key);expect(first.statusCode,first.body).toBe(201);const second=await send(body,key);expect(second.statusCode,second.body).toBe(201);expect(second.json()).toEqual(first.json());
  const receipt=await application.app.inject({url:`/api/device-commands/operations/${key}`,headers:{cookie}});expect(receipt.statusCode,receipt.body).toBe(200);expect(receipt.json()).toMatchObject({state:'COMPLETED',status:201,body:first.json()});
  const altered=await send({kind:'ISSUE',deskId:f.desk.id,roomStayId:f.stay,expectedStayVersion:1,amount:2},key);expect(altered.statusCode,altered.body).toBe(409);expect(altered.json()).toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
  expect(await handle.db.selectFrom('device_command').select('id').where('desk_id','=',f.desk.id).execute()).toHaveLength(1);
  await handle.db.deleteFrom('device_desk_staff').where('desk_id','=',f.desk.id).execute();expect((await send(body,key)).statusCode).toBe(403);expect((await application.app.inject({url:`/api/device-commands/operations/${key}`,headers:{cookie}})).statusCode).toBe(403);
 });
 it('a rejected physical intent has a stable authorized receipt after settings are repaired, requiring a fresh UUID to issue',async()=>{
  const f=await fixture(),key=randomUUID(),body={kind:'ISSUE',deskId:f.desk.id,roomStayId:f.stay,expectedStayVersion:1,amount:1};await handle.db.updateTable('stay_settings').set({card_expiry_local_time:null}).execute();let original:unknown;
  try{const first=await send(body,key);expect(first.statusCode,first.body).toBe(409);expect(first.json()).toMatchObject({code:'CARD_EXPIRY_REQUIRED'});original=first.json();}finally{await handle.db.updateTable('stay_settings').set({card_expiry_local_time:'12:00:00'}).execute();}
  const repeat=await send(body,key);expect(repeat.statusCode,repeat.body).toBe(409);expect(repeat.json()).toEqual(original);const receipt=await application.app.inject({url:`/api/device-commands/operations/${key}`,headers:{cookie}});expect(receipt.statusCode,receipt.body).toBe(200);expect(receipt.json()).toMatchObject({state:'COMPLETED',status:409,body:original});
  expect((await send({...body,amount:2},key)).json()).toMatchObject({code:'IDEMPOTENCY_CONFLICT'});expect((await send(body)).statusCode).toBe(201);
  await handle.db.deleteFrom('device_desk_staff').where('desk_id','=',f.desk.id).execute();expect((await application.app.inject({url:`/api/device-commands/operations/${key}`,headers:{cookie}})).statusCode).toBe(403);
 });
 it('KEY-05 HTTP recovery stores stable rejection/success receipts, blocks cross-operation UUID reuse and rechecks current assignment',async()=>{
  const f=await fixture(),id=await timeoutWithoutReport(f),readCommandId=await recoveredRead(f,{...physical(),lockCode:f.room});const post=(input:object,key:string)=>application.app.inject({method:'POST',url:`/api/device-commands/${id}/reconciliations`,payload:input,headers:{origin,cookie,'x-csrf-token':csrf,'idempotency-key':key}});
  const wrong={...review,decision:'REGISTER_CARD',readCommandId,expectedStayVersion:2},rejectedKey=randomUUID();const rejected=await post(wrong,rejectedKey);expect(rejected.statusCode,rejected.body).toBe(409);expect(rejected.json()).toMatchObject({code:'STALE_VERSION'});
  await handle.db.updateTable('room_stay').set({version:2}).where('id','=',f.stay).execute();const replay=await post(wrong,rejectedKey);expect(replay.statusCode,replay.body).toBe(409);expect(replay.json()).toEqual(rejected.json());
  const refusedReceipt=await application.app.inject({url:`/api/device-commands/operations/${rejectedKey}`,headers:{cookie}});expect(refusedReceipt.statusCode,refusedReceipt.body).toBe(200);expect(refusedReceipt.json()).toMatchObject({state:'COMPLETED',status:409,body:{code:'STALE_VERSION'}});
  const key=randomUUID(),success=await post(wrong,key);expect(success.statusCode,success.body).toBe(201);expect((await post(wrong,key)).json()).toEqual(success.json());expect(success.json()).toMatchObject({command:{state:'UNKNOWN',confirmedCardCount:1}});
  expect((await send({kind:'READ',deskId:f.desk.id},key)).json()).toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
  const receipt=await application.app.inject({url:`/api/device-commands/operations/${key}`,headers:{cookie}});expect(receipt.statusCode,receipt.body).toBe(200);expect(receipt.json()).toMatchObject({state:'COMPLETED',status:201,body:success.json()});
  await handle.db.deleteFrom('device_desk_staff').where('desk_id','=',f.desk.id).execute();expect((await post(wrong,key)).statusCode).toBe(403);expect((await application.app.inject({url:`/api/device-commands/operations/${key}`,headers:{cookie}})).statusCode).toBe(403);
 });
 it('device credentials cannot call employee routes; employees still need origin, CSRF and operation UUID',async()=>{
  const f=await fixture(),payload={kind:'READ',deskId:f.desk.id};
  expect((await application.app.inject({method:'POST',url:'/api/device-commands',payload,headers:{origin,authorization:f.authorization,'idempotency-key':randomUUID()}})).statusCode).toBe(401);
  expect((await application.app.inject({method:'POST',url:'/api/device-commands',payload,headers:{cookie,origin,'idempotency-key':randomUUID()}})).statusCode).toBe(403);
  expect((await application.app.inject({method:'POST',url:'/api/device-commands',payload,headers:{cookie,origin,'x-csrf-token':csrf}})).statusCode).toBe(400);
  expect(await handle.db.selectFrom('device_command').select('id').where('desk_id','=',f.desk.id).execute()).toHaveLength(0);
 });
});

describe('KEY-05 DEV-05 queued intent and result visibility boundaries',()=>{
 async function legacyPending(f:Awaited<ReturnType<typeof fixture>>,sourceId:string) {
  // Older desks could enqueue duplicate intents before the first lease.
  const source=await handle.db.selectFrom('device_command').select(['payload','context']).where('id','=',sourceId).executeTakeFirstOrThrow();
  const id=randomUUID();
  await handle.db.insertInto('device_command').values({...source,id,actor_id:actor,desk_id:f.desk.id,target_device_id:f.device.id,room_id:f.room,room_stay_id:f.stay,key_card_id:null,kind:'ISSUE'}).execute();
  return id;
 }
 it('a legacy queued intent cannot execute after the first becomes unknown',async()=>{
  const f=await fixture(),first=await issue(f,1);
  expect((await claimCommandOnce(handle.db,f.authorization,randomUUID(),true)).command?.id).toBe(first.command.id);
  const second=await legacyPending(f,first.command.id);
  await report(f,first.command.id,[],'UNKNOWN');
  expect((await claimCommandOnce(handle.db,f.authorization,randomUUID(),true)).command).toBeNull();
  expect((await readOwnDeviceCommand(handle.db,actor,second)).command).toMatchObject({state:'FAILED',businessError:'COMMAND_RESULT_UNKNOWN'});
 });
 it.each(['PENDING','CLAIMED'] as const)('DEV-05 revocation frees only unclaimed work (%s)',async state=>{
  const a=await fixture(),b={...a,...await pairedDesk(a.building)};
  const first=await issue(a,1);
  if(state==='CLAIMED')expect((await claimCommandOnce(handle.db,a.authorization,randomUUID(),true)).command?.id).toBe(first.command.id);
  await handle.db.transaction().execute(db=>revokeDevice(db,a.device.id,admin,{expectedVersion:1,reason:'合成故障设备吊销'}));
  await expect(claimCommandOnce(handle.db,a.authorization,randomUUID(),true)).rejects.toMatchObject({code:'DEVICE_REVOKED'});
  if(state==='CLAIMED'){
   await expect(issue(b,1)).rejects.toMatchObject({code:'COMMAND_ISSUE_PENDING'});
  }else{
   const fresh=await issue(b,1);
   expect((await claimCommandOnce(handle.db,b.authorization,randomUUID(),true)).command?.id).toBe(fresh.command.id);
  }
 });
 it.each([['PENDING','NEW'],['PENDING','COPY'],['CLAIMED','COPY']] as const)('DEV-05 停用桌位仅作废未领取的发卡命令 (%s %s)',async (state,kind)=>{
  const a=await fixture(),b={...a,...await pairedDesk(a.building)};
  const version=kind==='COPY'?2:1;
  if(kind==='COPY'){
   const seed=await issue(a,1);
   await claimCommandOnce(handle.db,a.authorization,randomUUID(),true);
   await report(a,seed.command.id,[physical()]);
  }
  const first=(await issue(a,1,version)).command;
  expect(first.payload).toMatchObject({issueKind:kind});
  if(state==='CLAIMED')expect((await claimCommandOnce(handle.db,a.authorization,randomUUID(),true)).command?.id).toBe(first.id);
  await handle.db.transaction().execute(db=>updateDesk(db,a.desk.id,admin,{
   name:a.desk.name,buildingIds:[a.building],staffIds:[actor],active:false,expectedVersion:a.desk.version,
  }));
  await expect(claimCommandOnce(handle.db,a.authorization,randomUUID(),true)).rejects.toMatchObject({code:'DEVICE_DESK_FORBIDDEN'});
  if(state==='CLAIMED'){
   await expect(issue(b,1,2)).rejects.toMatchObject({code:'COMMAND_ISSUE_PENDING'});
  }else{
   const fresh=(await issue(b,1,version)).command;
   await handle.db.transaction().execute(db=>updateDesk(db,a.desk.id,admin,{
    name:a.desk.name,buildingIds:[a.building],staffIds:[actor],active:true,expectedVersion:a.desk.version+1,
   }));
   expect((await readOwnDeviceCommand(handle.db,actor,first.id)).command).toMatchObject({
    state:'FAILED',claimedAt:null,businessError:'DEVICE_DESK_INACTIVE',
   });
   expect(await handle.db.selectFrom('audit_event').select('actor_id').where('entity_id','=',first.id)
    .where('action','=','device.command.cancelled').execute()).toEqual([{actor_id:admin}]);
   expect((await claimCommandOnce(handle.db,a.authorization,randomUUID(),true)).command).toBeNull();
   expect((await claimCommandOnce(handle.db,b.authorization,randomUUID(),true)).command?.id).toBe(fresh.id);
  }
 });
 it('KEY-05 a reissue decision requires a new COPY request even when the version and issue kind are unchanged',async()=>{
  const a=await fixture(),b={...a,...await pairedDesk(a.building)};
  const seed=await issue(a,1);
  await claimCommandOnce(handle.db,a.authorization,randomUUID(),true);
  await report(a,seed.command.id,[physical()]);
  const original=(await issue(a,2,2)).command;
  await claimCommandOnce(handle.db,a.authorization,randomUUID(),true);
  const old=await legacyPending(b,original.id);
  await report(a,original.id,[],'UNKNOWN');
  const readCommandId=await recoveredRead(a,null);
  await reconcile(original.id,{...review,decision:'ALLOW_REISSUE',readCommandId,expectedStayVersion:2,acknowledgedUnverifiedCount:2});
  const fresh=(await issue(b,1,2)).command;
  expect((await claimCommandOnce(handle.db,b.authorization,randomUUID(),true)).command).toBeNull();
  expect((await readOwnDeviceCommand(handle.db,actor,old)).command).toMatchObject({state:'FAILED',claimedAt:null,businessError:'COMMAND_TARGET_CHANGED'});
  expect((await claimCommandOnce(handle.db,b.authorization,randomUUID(),true)).command).toMatchObject({id:fresh.id,payload:{issueKind:'COPY',amount:1}});
 });
 it('KEY-07 different employees concurrently requesting COPY enqueue only one batch across desks',async()=>{
  const a=await fixture(),b=await pairedDesk(a.building,admin);
  const seed=await issue(a,1);
  await claimCommandOnce(handle.db,a.authorization,randomUUID(),true);
  await report(a,seed.command.id,[physical()]);
  let second!:Promise<unknown>;
  await handle.db.transaction().execute(async first=>{
   await first.selectFrom('staff').select('id').where('id','=',actor).forUpdate().execute();
   const input={kind:'ISSUE' as const,roomStayId:a.stay,expectedStayVersion:2,amount:1};
   const batch=await createDeviceCommand(first,actor,{...input,deskId:a.desk.id},randomUUID());
   expect(batch.command.payload).toMatchObject({issueKind:'COPY'});
   let waitingPid:number|undefined;
   second=handle.db.transaction().execute(async db=>{
    await db.selectFrom('staff').select('id').where('id','=',admin).forUpdate().execute();
    waitingPid=(await sql<{pid:number}>`select pg_backend_pid() as pid`.execute(db)).rows[0]!.pid;
    return createDeviceCommand(db,admin,{...input,deskId:b.desk.id},randomUUID());
   }).catch((error:unknown)=>error);
   await vi.waitFor(async()=>{
    if(!waitingPid)throw new Error('Waiting for second transaction');
    const locks=await sql<{blocked:boolean}>`select pg_backend_pid() = any(pg_blocking_pids(${waitingPid}::int)) as blocked`.execute(first);
    expect(locks.rows[0]?.blocked).toBe(true);
   },{timeout:5000,interval:10});
  });
  expect(await second).toMatchObject({code:'COMMAND_ISSUE_PENDING'});
  const claims=await Promise.all([a,b].map(f=>claimCommandOnce(handle.db,f.authorization,randomUUID(),true)));
  expect(claims.filter(c=>c.command)).toHaveLength(1);
 });
 it.each(['SUCCESS','FAILED'] as const)('KEY-04 KEY-07 two desks cannot duplicate COPY while a %s report awaits binding',async outcome=>{
  const a=await fixture(),b={...a,...await pairedDesk(a.building)};
  const seed=await issue(a,1);
  await claimCommandOnce(handle.db,a.authorization,randomUUID(),true);
  await report(a,seed.command.id,[physical()]);
  const first=(await issue(a,outcome==='SUCCESS'?1:2,2)).command;
  expect(first.payload).toMatchObject({issueKind:'COPY'});
  await expect(issue(b,1,2)).rejects.toMatchObject({code:'COMMAND_ISSUE_PENDING'});
  expect((await claimCommandOnce(handle.db,a.authorization,randomUUID(),true)).command?.id).toBe(first.id);
  await expect(issue(b,1,2)).rejects.toMatchObject({code:'COMMAND_ISSUE_PENDING'});
  await recordDeviceCommandResult(handle.db,a.authorization,first.id,randomUUID(),{
   kind:'ISSUE',outcome,errorCode:outcome==='SUCCESS'?null:'NO_CARD',cards:[physical()],
  });
  expect((await readOwnDeviceCommand(handle.db,actor,first.id)).command).toMatchObject({businessState:'PENDING',currentStayVersion:2});
  await expect(issue(b,1,2)).rejects.toMatchObject({code:'COMMAND_ISSUE_PENDING'});
  const queued=await legacyPending(b,first.id);
  expect((await claimCommandOnce(handle.db,b.authorization,randomUUID(),true)).command).toBeNull();
  expect((await readOwnDeviceCommand(handle.db,actor,queued)).command).toMatchObject({state:'FAILED',claimedAt:null,businessError:'COMMAND_ISSUE_PENDING'});
  await applyDeviceCommandResult(handle.db,first.id);
  await expect(issue(b,1,2)).rejects.toMatchObject({code:'STALE_VERSION'});
  expect((await claimCommandOnce(handle.db,b.authorization,randomUUID(),true)).command).toBeNull();
  const next=(await issue(b,1,3)).command;
  expect(next.id).not.toBe(first.id);
  expect(next.payload).toMatchObject({issueKind:'COPY',amount:1});
  expect((await claimCommandOnce(handle.db,b.authorization,randomUUID(),true)).command?.id).toBe(next.id);
  await report(b,next.id,[physical()]);
  expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id','=',a.stay).where('issue_kind','=','COPY').execute()).toHaveLength(2);
 });
 it('known out-of-scope readback stays private even to its author while an unknown lock can be inspected without automatic binding',async()=>{
  const f=await fixture(),other=await fixture(),read=await create({kind:'READ',deskId:f.desk.id});await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);await recordDeviceCommandResult(handle.db,f.authorization,read.command.id,randomUUID(),{kind:'READ',outcome:'SUCCESS',errorCode:null,card:{...physical(),lockCode:other.room}});
  await expect(readOwnDeviceCommand(handle.db,actor,read.command.id)).rejects.toMatchObject({code:'DEVICE_DESK_FORBIDDEN'});
  const unknown=await create({kind:'READ',deskId:f.desk.id});await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);await recordDeviceCommandResult(handle.db,f.authorization,unknown.command.id,randomUUID(),{kind:'READ',outcome:'SUCCESS',errorCode:null,card:{...physical(),lockCode:randomUUID()}});
  expect((await readOwnDeviceCommand(handle.db,actor,unknown.command.id)).command.result).toMatchObject({outcome:'SUCCESS'});expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id','=',f.stay).execute()).toHaveLength(0);
 });
 it('an offline encoder cannot enqueue writes and a wrong-building desk cannot target another stay',async()=>{
  const f=await fixture(),other=await fixture();await expect(create({kind:'ISSUE',deskId:f.desk.id,roomStayId:other.stay,expectedStayVersion:1,amount:1})).rejects.toMatchObject({code:'DEVICE_DESK_FORBIDDEN'});
  await handle.db.updateTable('device').set({last_seen_at:new Date('2020-01-01T00:00:00Z')}).where('id','=',f.device.id).execute();await expect(issue(f,1)).rejects.toMatchObject({code:'DEVICE_NOT_READY'});
 });
});

it.each(['complete','partial'])('DEV-05 READ rechecks an out-of-scope %s result that commits while its owner waits for the command lock',async(shape)=>{
 const f=await fixture(),other=await fixture(),read=await create({kind:'READ',deskId:f.desk.id});await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);
 let release!:()=>void,announce!:(pid:number)=>void;const gate=new Promise<void>(resolve=>{release=resolve;}),ready=new Promise<number>(resolve=>{announce=resolve;});
 const writer=handle.db.transaction().execute(async db=>{await db.selectFrom('device_command').select('id').where('id','=',read.command.id).forUpdate().execute();announce((await sql<{pid:number}>`select pg_backend_pid() as pid`.execute(db)).rows[0]!.pid);await gate;
  const result=shape==='complete'?{kind:'READ' as const,outcome:'SUCCESS' as const,errorCode:null,card:{...physical(),lockCode:other.room}}:{kind:'READ' as const,outcome:'UNKNOWN' as const,errorCode:'UNKNOWN' as const,card:null,observations:[{chipSerial:randomUUID(),lockCode:other.room,validFrom:null,validUntil:physical().validUntil,guestCard:true}]};
  await db.insertInto('device_command_result').values({command_id:read.command.id,result_hash:requestHash(result),result}).execute();await db.updateTable('device_command').set({state:shape==='complete'?'SUCCEEDED':'UNKNOWN',finished_at:sql<Date>`clock_timestamp()`,business_state:'NO_CHANGE'}).where('id','=',read.command.id).execute();
 });
 const pid=await ready,reader=readOwnDeviceCommand(handle.db,actor,read.command.id).then(value=>({value,error:null}),error=>({value:null,error:error as {code:string}}));
 try{await vi.waitFor(async()=>{const rows=await sql<{count:string}>`select count(*) from pg_stat_activity where ${pid}=any(pg_blocking_pids(pid)) and query like '%device_command%'`.execute(handle.db);expect(Number(rows.rows[0]!.count)).toBeGreaterThanOrEqual(1);},{timeout:5000,interval:10});}
 finally{release();await writer;}
 expect((await reader).error).toMatchObject({code:'DEVICE_DESK_FORBIDDEN'});
});

const recoveredRead=async(f:Awaited<ReturnType<typeof fixture>>,card:ReturnType<typeof physical>&{lockCode:string}|null)=>{const read=await create({kind:'READ',deskId:f.desk.id});await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);await recordDeviceCommandResult(handle.db,f.authorization,read.command.id,randomUUID(),{kind:'READ',outcome:card?'SUCCESS':'FAILED',errorCode:card?null:'NO_CARD',card});return read.command.id;};
const reconcile=(id:string,input:Parameters<typeof reconcileDeviceCommand>[3],who=actor)=>handle.db.transaction().execute(async db=>{await db.selectFrom('staff').select('id').where('id','=',who).forUpdate().execute();return reconcileDeviceCommand(db,who,id,input,randomUUID(),deviceReasonTestServices);});
const review={reason:'合成现场逐张读卡并确认剩余张数',confirmedPhysicalReview:true as const};
describe('KEY-05 explicit unknown-result reconciliation',()=>{
 it('registers only the readback card, preserves UNKNOWN and requires an explicit separate decision before new COPY issuance',async()=>{
  const f=await fixture(),original=await issue(f,2);await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);await report(f,original.command.id,[],'UNKNOWN');const readCommandId=await recoveredRead(f,{...physical(),lockCode:f.room});
  const input={...review,decision:'REGISTER_CARD' as const,readCommandId,expectedStayVersion:1};const registered=await reconcile(original.command.id,input);expect(registered.command).toMatchObject({state:'UNKNOWN',confirmedCardCount:1,unverifiedCardCount:1,allowedReissue:false});
  expect((await reconcile(original.command.id,input)).command.reconciliations).toHaveLength(1);await expect(issue(f,1,2)).rejects.toMatchObject({code:'COMMAND_RESULT_UNKNOWN'});
  const allowed=await reconcile(original.command.id,{...review,decision:'ALLOW_REISSUE',readCommandId,expectedStayVersion:2,acknowledgedUnverifiedCount:1});expect(allowed.command).toMatchObject({state:'UNKNOWN',allowedReissue:true,unverifiedCardCount:1});expect(await handle.db.selectFrom('device_command').select('id').where('room_stay_id','=',f.stay).execute()).toHaveLength(1);
  expect((await issue(f,1,2)).command.payload).toMatchObject({issueKind:'COPY'});expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id','=',f.stay).execute()).toHaveLength(1);
 });
 it('an empty encoder does not prove zero written cards; acknowledgement must match all unverified cards and never automatically enqueues a retry',async()=>{
  const f=await fixture(),original=await issue(f,3);await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);await report(f,original.command.id,[],'UNKNOWN');const readCommandId=await recoveredRead(f,null);
  await expect(reconcile(original.command.id,{...review,decision:'ALLOW_REISSUE',readCommandId,expectedStayVersion:1,acknowledgedUnverifiedCount:0})).rejects.toMatchObject({code:'COMMAND_TARGET_CHANGED'});
  const value=await reconcile(original.command.id,{...review,decision:'ALLOW_REISSUE',readCommandId,expectedStayVersion:1,acknowledgedUnverifiedCount:3});expect(value.command).toMatchObject({state:'UNKNOWN',confirmedCardCount:0,unverifiedCardCount:3,allowedReissue:true});expect(value.command.reconciliations).toHaveLength(1);
  expect(await handle.db.selectFrom('device_command').select('id').where('room_stay_id','=',f.stay).execute()).toHaveLength(1);expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id','=',f.stay).execute()).toHaveLength(0);
 });
 it('overlong validity, another building, non-owner and stale stay cannot manufacture a business binding',async()=>{
  const f=await fixture(),other=await fixture(),original=await issue(f,1);await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);await report(f,original.command.id,[],'UNKNOWN');
  const long=await recoveredRead(f,{...physical(),lockCode:f.room,validUntil:'2099-06-05T04:00:00.000Z'});await expect(reconcile(original.command.id,{...review,decision:'REGISTER_CARD',readCommandId:long,expectedStayVersion:1})).rejects.toMatchObject({code:'COMMAND_RESULT_MISMATCH'});
  const outside=await recoveredRead(f,{...physical(),lockCode:other.room});await expect(reconcile(original.command.id,{...review,decision:'REGISTER_CARD',readCommandId:outside,expectedStayVersion:1})).rejects.toMatchObject({code:'DEVICE_DESK_FORBIDDEN'});
  const readCommandId=await recoveredRead(f,{...physical(),lockCode:f.room});await expect(reconcile(original.command.id,{...review,decision:'REGISTER_CARD',readCommandId,expectedStayVersion:1},admin)).rejects.toMatchObject({code:'NOT_FOUND'});await expect(reconcile(original.command.id,{...review,decision:'REGISTER_CARD',readCommandId,expectedStayVersion:2})).rejects.toMatchObject({code:'STALE_VERSION'});
  expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id','=',f.stay).execute()).toHaveLength(0);
 });
});

async function timeoutWithoutReport(f:Awaited<ReturnType<typeof fixture>>,amount=1){
 const id=randomUUID(),now=(await sql<{now:Date}>`select clock_timestamp() as now`.execute(handle.db)).rows[0]!.now;
 await handle.db.insertInto('device_command').values({id,actor_id:actor,desk_id:f.desk.id,target_device_id:f.device.id,room_id:f.room,room_stay_id:f.stay,key_card_id:null,kind:'ISSUE',state:'UNKNOWN',payload:{kind:'ISSUE',lockCode:f.room,amount,issueKind:'NEW',validFrom:'2099-05-31T16:00:00.000Z',validUntil:'2099-06-04T04:00:00.000Z'},context:{kind:'ISSUE',stayVersion:1,during:'[2099-06-01,2099-06-04)',expiryLocalTime:'12:00',issueKind:'NEW'},created_at:new Date(now.valueOf()-480000),claimed_at:new Date(now.valueOf()-420000),unknown_after:new Date(now.valueOf()-60000),business_state:'REQUIRES_RECONCILIATION',business_error:'COMMAND_RESULT_UNKNOWN'}).execute();return id;
}
describe('KEY-05 recovery evidence ownership, races and late facts',()=>{
 it('late unbound cards invalidate prior permission until a fresh read, registration and new decision',async()=>{
  const f=await fixture(),id=await timeoutWithoutReport(f),chip=randomUUID();
  const before=await recoveredRead(f,null);
  await reconcile(id,{...review,decision:'ALLOW_REISSUE',readCommandId:before,expectedStayVersion:1,acknowledgedUnverifiedCount:1});
  await handle.db.updateTable('room_stay').set({version:2}).where('id','=',f.stay).execute();
  await report(f,id,[physical(chip)]);
  const late=(await readOwnDeviceCommand(handle.db,actor,id)).command;
  expect(late).toMatchObject({state:'SUCCEEDED',businessState:'REQUIRES_RECONCILIATION',allowedReissue:false,cards:[{keyCardId:null}]});
  await expect(issue(f,1,2)).rejects.toMatchObject({code:'COMMAND_RESULT_UNKNOWN'});
  const readCommandId=await recoveredRead(f,{...physical(chip),lockCode:f.room});
  await reconcile(id,{...review,decision:'REGISTER_CARD',readCommandId,expectedStayVersion:2});
  await expect(issue(f,1,3)).rejects.toMatchObject({code:'COMMAND_RESULT_UNKNOWN'});
  const renewed=await reconcile(id,{...review,decision:'ALLOW_REISSUE',readCommandId,expectedStayVersion:3,acknowledgedUnverifiedCount:0});
  expect(renewed.command.allowedReissue).toBe(true);
  expect(renewed.command.reconciliations.filter(r=>r.decision==='ALLOW_REISSUE')).toHaveLength(2);
  expect((await issue(f,1,3)).command.payload).toMatchObject({issueKind:'COPY'});
 });
 it('an earlier reissue decision cannot bypass binding of a late UNKNOWN report',async()=>{
  const f=await fixture(),id=await timeoutWithoutReport(f),readCommandId=await recoveredRead(f,null);
  await reconcile(id,{...review,decision:'ALLOW_REISSUE',readCommandId,expectedStayVersion:1,acknowledgedUnverifiedCount:1});
  await recordDeviceCommandResult(handle.db,f.authorization,id,randomUUID(),{
   kind:'ISSUE',outcome:'UNKNOWN',errorCode:'NETWORK_TIMEOUT',cards:[physical()],
  });
  await expect(issue(f,1)).rejects.toMatchObject({code:'COMMAND_RESULT_UNKNOWN'});
  await applyDeviceCommandResult(handle.db,id);
  expect((await readOwnDeviceCommand(handle.db,actor,id)).command).toMatchObject({confirmedCardCount:1,currentStayVersion:2});
  expect((await claimCommandOnce(handle.db,f.authorization,randomUUID(),true)).command).toBeNull();
 });
 it('concurrent identical confirmations create exactly one card and audit; a read cannot be reused for another original command',async()=>{
  const f=await fixture(),id=await timeoutWithoutReport(f),readCommandId=await recoveredRead(f,{...physical(),lockCode:f.room}),input={...review,decision:'REGISTER_CARD' as const,readCommandId,expectedStayVersion:1};
  const values=await Promise.all([reconcile(id,input),reconcile(id,input)]);expect(values[0]).toEqual(values[1]);expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id','=',f.stay).execute()).toHaveLength(1);expect(await handle.db.selectFrom('device_command_reconciliation').select('id').where('command_id','=',id).execute()).toHaveLength(1);
  const other=await timeoutWithoutReport(f);await expect(reconcile(other,{...input,expectedStayVersion:2})).rejects.toMatchObject({code:'COMMAND_RESULT_CONFLICT'});
  await expect(handle.db.updateTable('device_command_reconciliation').set({reason:'合成尝试覆盖确认'}).where('command_id','=',id).execute()).rejects.toMatchObject({code:'23514'});
 });
 it('a fresh read may associate a late first physical report with the previously recovered card without making another card',async()=>{
  const f=await fixture(),id=await timeoutWithoutReport(f),chip=randomUUID(),readCommandId=await recoveredRead(f,{...physical(chip),lockCode:f.room});await reconcile(id,{...review,decision:'REGISTER_CARD',readCommandId,expectedStayVersion:1});
  await report(f,id,[physical(chip)]);expect((await readOwnDeviceCommand(handle.db,actor,id)).command.cards[0]!.keyCardId).toBeNull();
  const fresh=await recoveredRead(f,{...physical(chip),lockCode:f.room});const after=await reconcile(id,{...review,decision:'REGISTER_CARD',readCommandId:fresh,expectedStayVersion:2});expect(after.command.cards[0]!.keyCardId).toBe(after.command.reconciliations[0]!.keyCardId);expect(after.command.confirmedCardCount).toBe(1);
  expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id','=',f.stay).execute()).toHaveLength(1);
 });
 it('ambiguous duplicate chip facts cannot be collapsed into one apparently reliable binding or acknowledged away',async()=>{
  const f=await fixture(),command=await issue(f,2),chip=randomUUID();await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);await report(f,command.command.id,[physical(chip),physical(chip)],'UNKNOWN');const readCommandId=await recoveredRead(f,{...physical(chip),lockCode:f.room});
  await expect(reconcile(command.command.id,{...review,decision:'REGISTER_CARD',readCommandId,expectedStayVersion:1})).rejects.toMatchObject({code:'COMMAND_RESULT_MISMATCH'});await expect(reconcile(command.command.id,{...review,decision:'ALLOW_REISSUE',readCommandId,expectedStayVersion:1,acknowledgedUnverifiedCount:2})).rejects.toMatchObject({code:'COMMAND_RESULT_CONFLICT'});
  expect((await readOwnDeviceCommand(handle.db,actor,command.command.id)).command.cards.every(c=>c.keyCardId===null)).toBe(true);
 });
 it('ended stays reject with a structured conflict before PostgreSQL card constraints, retaining unknown physical evidence',async()=>{
  const f=await fixture(),id=await timeoutWithoutReport(f),readCommandId=await recoveredRead(f,{...physical(),lockCode:f.room});
  await handle.db.transaction().execute(async db=>{const eventId=randomUUID();await db.insertInto('reservation_event').values({id:eventId,reservation_id:f.reservation,type:'RESERVATION_CANCELLED',actor_id:actor,details:{reason:'合成已取消住宿'}}).execute();await db.updateTable('bed_hold').set({active:false}).where('room_stay_id','=',f.stay).execute();await db.updateTable('room_stay').set({status:'CANCELLED',release_kind:'CANCELLED',cancellation_event_id:eventId,version:2}).where('id','=',f.stay).execute();});
  await expect(reconcile(id,{...review,decision:'REGISTER_CARD',readCommandId,expectedStayVersion:2})).rejects.toMatchObject({code:'COMMAND_TARGET_CHANGED'});expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id','=',f.stay).execute()).toHaveLength(0);
 });
 it('a physical chip still assigned elsewhere cannot be recovered onto this stay even with a successful matching read',async()=>{
  const first=await fixture(),issued=await issue(first,1),chip=randomUUID();await claimCommandOnce(handle.db,first.authorization,randomUUID(),true);await report(first,issued.command.id,[physical(chip)]);
  const second=await fixture(),id=await timeoutWithoutReport(second),readCommandId=await recoveredRead(second,{...physical(chip),lockCode:second.room});await expect(reconcile(id,{...review,decision:'REGISTER_CARD',readCommandId,expectedStayVersion:1})).rejects.toMatchObject({code:'CARD_IDENTITY_CONFLICT'});
  expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id','=',second.stay).execute()).toHaveLength(0);
 });
});

it('KEY-05 KEY-09 cannot register a pre-checkout card during an in-flight room checkout', async()=>{
 const f=await fixture(),id=await timeoutWithoutReport(f),readCommandId=await recoveredRead(f,{...physical(),lockCode:f.room});
 const now=(await sql<{now:Date}>`select clock_timestamp() as now`.execute(handle.db)).rows[0]!.now;
 await handle.db.insertInto('device_command').values({id:randomUUID(),actor_id:actor,desk_id:f.desk.id,target_device_id:f.device.id,room_id:f.room,room_stay_id:null,key_card_id:null,kind:'CHECKOUT',state:'CLAIMED',payload:{kind:'CHECKOUT',lockCode:f.room},context:{},claimed_at:now,unknown_after:new Date(now.valueOf()+360000)}).execute();
 await expect(reconcile(id,{...review,decision:'REGISTER_CARD',readCommandId,expectedStayVersion:1})).rejects.toMatchObject({code:'ROOM_DEVICE_EXECUTION_BLOCKED'});
 expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id','=',f.stay).execute()).toHaveLength(0);
});
it('KEY-05 KEY-09 a completed whole-room checkout invalidates old readback registration and requires a fresh read before a reissue decision',async()=>{
 const f=await fixture(),id=await timeoutWithoutReport(f),readCommandId=await recoveredRead(f,{...physical(),lockCode:f.room});
 const current=await previewRoomCheckout(handle.db,f.room);await handle.db.transaction().execute(db=>confirmRoomCheckout(db,actor,f.room,{snapshot:current.snapshot,confirmedPerformed:true,reason:'合成已在线下门锁办理整房退房'},deviceReasonTestServices));
 await expect(reconcile(id,{...review,decision:'REGISTER_CARD',readCommandId,expectedStayVersion:1})).rejects.toMatchObject({code:'COMMAND_TARGET_CHANGED'});
 await expect(reconcile(id,{...review,decision:'ALLOW_REISSUE',readCommandId,expectedStayVersion:1,acknowledgedUnverifiedCount:1})).rejects.toMatchObject({code:'COMMAND_TARGET_CHANGED'});
 const fresh=await recoveredRead(f,null);expect((await reconcile(id,{...review,decision:'ALLOW_REISSUE',readCommandId:fresh,expectedStayVersion:1,acknowledgedUnverifiedCount:1})).command.allowedReissue).toBe(true);
 expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id','=',f.stay).execute()).toHaveLength(0);
});


describe('KEY-04 KEY-06 STAY-01 real issuance to actual arrival',()=>{
 it('a reliably issued device card enables check-in without bypassing the normal card guard',async()=>{
  const f=await fixture(),command=await issue(f,1);
  await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);await report(f,command.command.id,[physical()]);
  const reservation=await handle.db.selectFrom('reservation').select('version').where('id','=',f.reservation).executeTakeFirstOrThrow();
  const stay=await handle.db.selectFrom('room_stay').select('version').where('id','=',f.stay).executeTakeFirstOrThrow();
  await handle.db.transaction().execute(async db=>{await db.selectFrom('staff').select('id').where('id','=',actor).forUpdate().execute();return checkInStays(db,f.reservation,actor,{expectedVersion:reservation.version,selections:[{scope:'ROOM',stayId:f.stay,expectedStayVersion:stay.version}],occurrence:{kind:'NOW'}},new Date('2099-06-01T04:00:00.000Z'));});
  expect(await handle.db.selectFrom('room_stay').select(['status','actual_check_in_at']).where('id','=',f.stay).executeTakeFirstOrThrow()).toEqual({status:'IN_HOUSE',actual_check_in_at:new Date('2099-06-01T04:00:00.000Z')});
  expect(await handle.db.selectFrom('key_card').select(['state','source','room_stay_id']).where('room_stay_id','=',f.stay).execute()).toEqual([{state:'ISSUED',source:'DEVICE',room_stay_id:f.stay}]);
 });
});

describe('KEY-05 DEV-05 incomplete READ observations',()=>{
 const partial=(lockCode:string)=>({chipSerial:randomUUID(),lockCode,validFrom:null,validUntil:'2099-06-04T04:00:00.000Z',guestCard:true});
 it('retains safe partial read facts durably and never creates a card or fills an absent start time',async()=>{
  const f=await fixture(),read=await create({kind:'READ',deskId:f.desk.id});await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);
  const result={kind:'READ',outcome:'UNKNOWN',errorCode:'UNKNOWN',card:null,observations:[partial(f.room)]},key=randomUUID();
  await recordDeviceCommandResult(handle.db,f.authorization,read.command.id,key,result);
  await recordDeviceCommandResult(handle.db,f.authorization,read.command.id,key,result);
  await applyDeviceCommandResult(handle.db,read.command.id);
  expect((await readOwnDeviceCommand(handle.db,actor,read.command.id)).command).toMatchObject({state:'UNKNOWN',result});
  expect((await handle.db.selectFrom('device_command_result').select('result').where('command_id','=',read.command.id).executeTakeFirstOrThrow()).result).toEqual(result);
  expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id','=',f.stay).execute()).toHaveLength(0);
  expect((await claimCommandOnce(handle.db,f.authorization,randomUUID(),true)).command).toBeNull();
 });
 it('checks every partial alias room against current desk authority and still permits an unmapped lock observation',async()=>{
  const f=await fixture(),other=await fixture();
  for(const lockCodes of [[f.room,other.room],[randomUUID()]]){
   const read=await create({kind:'READ',deskId:f.desk.id});await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);
   const result={kind:'READ',outcome:'UNKNOWN',errorCode:'UNKNOWN',card:null,observations:lockCodes.map(partial)};
   await recordDeviceCommandResult(handle.db,f.authorization,read.command.id,randomUUID(),result);
   if(lockCodes.includes(other.room))await expect(readOwnDeviceCommand(handle.db,actor,read.command.id)).rejects.toMatchObject({code:'DEVICE_DESK_FORBIDDEN'});
   else expect((await readOwnDeviceCommand(handle.db,actor,read.command.id)).command.result).toEqual(result);
  }
 });
 it.each(['UNKNOWN','FAILED'] as const)('partial observations cannot authorize registration or reissue even when the vendor outcome is %s',async(outcome)=>{
  const f=await fixture(),id=await timeoutWithoutReport(f),read=await create({kind:'READ',deskId:f.desk.id});await claimCommandOnce(handle.db,f.authorization,randomUUID(),true);
  await recordDeviceCommandResult(handle.db,f.authorization,read.command.id,randomUUID(),{kind:'READ',outcome,errorCode:outcome==='FAILED'?'NO_CARD':'UNKNOWN',card:null,observations:[partial(f.room)]});
  for(const decision of ['REGISTER_CARD','ALLOW_REISSUE'] as const){const input={...review,readCommandId:read.command.id,expectedStayVersion:1};await expect(reconcile(id,decision==='ALLOW_REISSUE'?{...input,decision,acknowledgedUnverifiedCount:1}:{...input,decision})).rejects.toMatchObject({code:'COMMAND_RESULT_MISMATCH'});}
  expect((await readOwnDeviceCommand(handle.db,actor,id)).command.allowedReissue).toBe(false);
  expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id','=',f.stay).execute()).toHaveLength(0);
 });
});
