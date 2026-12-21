import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { deviceReasonTestConfig } from './device-reason-test-services.js';
import { asJson } from '../inventory-common.js';
import { cancelPendingRoomCheckouts } from '../room-checkout.js';
import { lockReservationRooms } from '../reservation-locks.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { sql } from 'kysely';
import { businessDateAt } from '@hms/domain';
import { CardBatchResponseSchema, KeyCardsResponseSchema, ReservationResponseSchema, RoomCheckoutsResponseSchema, RoomCheckoutPreviewSchema, RoomCheckoutResponseSchema, DeskResponseSchema } from '@hms/contracts';
import { createDevelopmentApplication } from '../dev-application.js';
import { createDesk, heartbeatDevice, pairDevice } from '../device-control.js';
import { claimCommandOnce, recordDeviceCommandResult } from '../device-command-broker.js';
import { applyDeviceCommandResult } from '../device-command-business.js';
import { digest } from '../security.js';
import { fixture, handle } from './stay-test-fixtures.js';
const actor='00000000-0000-4000-8000-000000000002',admin='00000000-0000-4000-8000-000000000001',origin='http://127.0.0.1:5173';
const day=(offset:number)=>businessDateAt(new Date(Date.now()+offset*86400000)),range=`[${day(-1)},${day(3)})`;
let app:Awaited<ReturnType<typeof createDevelopmentApplication>>,cookie:string,csrf:string;
const write=(url:string,payload:object,key:string=randomUUID())=>app.app.inject({method:'POST',url:`/api${url}`,payload,headers:{origin,cookie,'x-csrf-token':csrf,'idempotency-key':key}});
const read=(url:string)=>app.app.inject({method:'GET',url:`/api${url}`,headers:{cookie}});
beforeAll(async()=>{app=await createDevelopmentApplication({personalData:deviceReasonTestConfig,connectionString:inject('databaseUrl'),origin,secureCookies:false,developmentKey:'synthetic-m8-room-checkout-session',outboxQueue:`hms.room-checkout-impact.${randomUUID()}`});const login=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId:actor}});expect(login.statusCode).toBe(201);cookie=login.cookies.map(c=>`${c.name}=${c.value}`).join('; ');csrf=login.json<{csrfToken:string}>().csrfToken;});
afterAll(async()=>app?.close());
async function arrived(mode:'PERSON'|'ROOM_BLOCK'='PERSON'){
 const f=await fixture(false,mode,'NONE',range),arrival=await write(`/reservations/${f.id}/stays/check-in`,{expectedVersion:1,selections:[{scope:'ROOM',stayId:f.stay,expectedStayVersion:1}],occurrence:{kind:'NOW'}});expect(arrival.statusCode,arrival.body).toBe(200);
 await handle.db.updateTable('room').set({lock_code:f.room}).where('id','=',f.room).execute();await handle.db.updateTable('building').set({key_mode:'DEVICE'}).where('id','=',f.building).execute();
 const card=randomUUID();await handle.db.insertInto('key_card').values({id:card,room_stay_id:f.stay,room_id:f.room,lock_code_snapshot:f.room,source:'DEVICE',issue_kind:'NEW',chip_serial:randomUUID(),valid:`[${day(-1)}T00:00:00+08:00,${day(3)}T12:00:00+08:00)`,issued_by:actor}).execute();return {...f,card};
}
async function leave(f:Awaited<ReturnType<typeof arrived>>,occupantIds?:string[],deskId?:string){const before=ReservationResponseSchema.parse((await read(`/reservations/${f.id}`)).json()).reservation;const result=await write(`/reservations/${f.id}/stays/check-out`,{expectedVersion:before.version,selections:[{stayId:f.stay,expectedStayVersion:before.stays.find(s=>s.id===f.stay)!.version,returnCardIds:[],...(occupantIds?{scope:'PEOPLE',occupantIds,capacityDisposition:'RELEASE'}:{scope:'ROOM',capacityDisposition:'RELEASE'})}],occurrence:{kind:'NOW'},...(deskId?{deviceCheckouts:[{roomId:f.room,deskId}]}:{})});expect(result.statusCode,result.body).toBe(200);return result;}
const intents=async(room:string)=>{const r=await read(`/rooms/${room}/checkout-intents`);expect(r.statusCode,r.body).toBe(200);return RoomCheckoutsResponseSchema.parse(r.json()).intents;};
async function device(building:string){const desk=DeskResponseSchema.parse((await handle.db.transaction().execute(db=>createDesk(db,admin,{name:syntheticLabel(),buildingIds:[building],staffIds:[actor]}))).body).desk;const code=randomBytes(32).toString('base64url'),secret=randomBytes(32).toString('base64url');await handle.db.insertInto('device_pairing').values({id:randomUUID(),desk_id:desk.id,created_by:admin,code_digest:digest(`device-pairing:v1:${code}`),created_at:sql<Date>`statement_timestamp()`,expires_at:sql<Date>`statement_timestamp()+interval '10 minutes'`}).execute();const paired=await handle.db.transaction().execute(db=>pairDevice(db,{pairingCode:code,clientSecret:secret,programVersion:'0.8.0'},randomUUID()));const authorization=`Device ${paired.device.id}.${secret}`;await handle.db.transaction().execute(db=>heartbeatDevice(db,authorization,randomUUID(),{programVersion:'0.8.0',adapterState:'READY',executingCommandId:null}));return {desk,device:paired.device,authorization};}
async function laterBooking(f:Awaited<ReturnType<typeof arrived>>){const id=randomUUID(),stay=randomUUID(),person=randomUUID(),member=randomUUID(),occupant=randomUUID(),later=`[${day(3)},${day(5)})`,card=randomUUID();
 await handle.db.transaction().execute(async db=>{await db.insertInto('reservation').values({id,reference:id,mode:'PERSON',source:'FRONT_DESK',during:later}).execute();await db.insertInto('person').values({id:person,name:'合成后续客人',gender:'MALE'}).execute();await db.insertInto('reservation_member').values({id:member,reservation_id:id,person_id:person,name_snapshot:'合成后续客人',gender_snapshot:'MALE',during:later}).execute();await db.insertInto('room_stay').values({id:stay,reservation_id:id,room_id:f.room,during:later,exclusive:false,gender_key:'MALE'}).execute();await db.insertInto('room_stay_occupant').values({id:occupant,reservation_id:id,room_stay_id:stay,room_id:f.room,member_id:member,person_id:person,bed_id:f.beds[2]!,during:later,active:true}).execute();await db.insertInto('person_hold').values({id:randomUUID(),occupant_id:occupant,person_id:person,during:later,active:true}).execute();await db.insertInto('bed_hold').values({id:randomUUID(),room_stay_id:stay,room_id:f.room,bed_id:f.beds[2]!,occupant_id:occupant,during:later,active:true}).execute();
  await db.insertInto('key_card').values({id:card,room_stay_id:stay,room_id:f.room,lock_code_snapshot:f.room,source:'DEVICE',issue_kind:'NEW',chip_serial:randomUUID(),valid:`[${day(3)}T00:00:00+08:00,${day(5)}T12:00:00+08:00)`,issued_by:actor}).execute();});
 return {reservationId:id,stay,card};}

type Impact={snapshot:string;otherStayCardCount:number;unboundCardCount:number};
async function departure(f:Awaited<ReturnType<typeof arrived>>){const before=ReservationResponseSchema.parse((await read(`/reservations/${f.id}`)).json()).reservation;const body={expectedVersion:before.version,selections:[{stayId:f.stay,expectedStayVersion:before.stays.find(s=>s.id===f.stay)!.version,returnCardIds:[],scope:'ROOM',capacityDisposition:'RELEASE'}],occurrence:{kind:'NOW'}};const r=await write(`/reservations/${f.id}/departure-device-preview`,{...body,selections:body.selections.map(({stayId,expectedStayVersion,scope})=>({stayId,expectedStayVersion,scope})),operation:'CHECK_OUT'});expect(r.statusCode,r.body).toBe(200);return {body,impact:r.json<{rooms:{impact:Impact}[]}>().rooms[0]!.impact};}
const confirmation=(impact:Impact)=>({snapshot:impact.snapshot,confirmed:true});
async function unbound(f:Awaited<ReturnType<typeof arrived>>,d:Awaited<ReturnType<typeof device>>){const id=randomUUID();await handle.db.insertInto('device_command').values({id,desk_id:d.desk.id,target_device_id:d.device.id,actor_id:actor,room_id:f.room,room_stay_id:f.stay,key_card_id:null,kind:'ISSUE',state:'UNKNOWN',claimed_at:sql<Date>`statement_timestamp()`,unknown_after:sql<Date>`statement_timestamp()+interval '360 seconds'`,payload:{kind:'ISSUE',lockCode:f.room,amount:1,issueKind:'COPY',validFrom:`${day(-1)}T00:00:00+08:00`,validUntil:`${day(3)}T12:00:00+08:00`},context:{}}).execute();await recordDeviceCommandResult(handle.db,d.authorization,id,randomUUID(),{kind:'ISSUE',outcome:'UNKNOWN',errorCode:'NETWORK_TIMEOUT',cards:[{chipSerial:randomUUID(),validFrom:`${day(-1)}T00:00:00+08:00`,validUntil:`${day(3)}T12:00:00+08:00`}]});return id;}
describe('LED-02 KEY-09 台账与整房注销', () => {
 const batch = { recipientName: '合成领卡人', cardCount: 3, purpose: 'GUEST', expiresOn: day(1) };
 async function register(roomId: string, action: 'create' | 'add', expired = false) {
  const data = expired ? { ...batch, expiresOn: day(-1), occurredAt: day(-3) + 'T12:00:00+08:00' } : batch;
  const input = { rooms: [{ roomId }], ...(!expired ? { registerOnly: true, manualFallback: true } : {}) };
  if (action === 'create') return write('/card-batches', { ...data, ...input });
  const created = CardBatchResponseSchema.parse((await write('/card-batches', data)).json()).batch;
  return app.app.inject({ method: 'PATCH', url: '/api/card-batches/' + created.id + '/rooms',
   headers: { origin, cookie, 'x-csrf-token': csrf, 'idempotency-key': randomUUID() },
   payload: { action, ...input } });
 }

 it('KEY-09 住宿、原卡和整房注销预览返回同一楼栋房号', async () => {
  const f = await arrived();
  const room = { roomId: f.room, roomNumber: '合成住宿操作', buildingName: syntheticLabel(f.building) };
  const order = ReservationResponseSchema.parse((await read('/reservations/' + f.id)).json()).reservation;
  expect(order.stays).toMatchObject([{ ...room, id: f.stay }]);
  const cards = KeyCardsResponseSchema.parse((await read('/key-cards?stayId=' + f.stay)).json()).cards;
  expect(cards).toMatchObject([{ ...room, id: f.card }]);
  const preview = RoomCheckoutPreviewSchema.parse((await read('/rooms/' + f.room + '/lock-checkout-preview')).json());
  expect(preview).toMatchObject(room);
 });

 it.each(['create', 'add'] as const)('%s 只登记不取消排队注销，领取时仍核对有效人工卡', async action => {
  const f = await arrived(), d = await device(f.building);
  await leave(f, undefined, d.desk.id);
  const queued = (await intents(f.room))[0]!;
  expect(queued.state).toBe('PENDING');
  const result = await register(f.room, action);
  expect(result.statusCode, result.body).toBe(action === 'create' ? 201 : 200);
  expect(result.json()).toMatchObject({ batch: { needsReview: true, rooms: [{ stayId: null }] } });
  expect(result.json()).not.toHaveProperty('checkoutWarning');
  expect((await intents(f.room))[0]).toMatchObject({ id: queued.id, state: 'PENDING' });
  expect((await claimCommandOnce(handle.db, d.authorization, randomUUID(), true)).command).toBeNull();
  expect((await intents(f.room))[0]).toMatchObject({ id: queued.id, state: 'CANCELLED' });
  expect(await handle.db.selectFrom('device_command').select(['state', 'business_error'])
   .where('id', '=', queued.commandId!).executeTakeFirst()).toEqual({ state: 'FAILED', business_error: 'ROOM_CHECKOUT_CONFIRMATION_STALE' });
 });

 it.each(['create', 'add'] as const)('%s 只登记不受已领取的整房注销阻止', async action => {
  const f = await arrived(), d = await device(f.building);
  await leave(f, undefined, d.desk.id);
  expect((await claimCommandOnce(handle.db, d.authorization, randomUUID(), true)).command?.id)
   .toBe((await intents(f.room))[0]!.commandId);
  const result = await register(f.room, action);
  expect(result.statusCode, result.body).toBe(action === 'create' ? 201 : 200);
  expect(result.json()).toMatchObject({ batch: { needsReview: true, rooms: [{ stayId: null }] } });
  expect(CardBatchResponseSchema.parse(result.json()).checkoutWarning).toEqual({
   roomIds: [f.room], message: '该房正在执行注销，刚做的卡可能已失效，请等注销完成后在必达重新制卡',
  });
  expect((await intents(f.room))[0]!.state).toBe('CLAIMED');
 });

 it('注销已领取时仍核对旧卡，核对后可占房登记，回执保留制卡提示', async () => {
  const f = await arrived(), d = await device(f.building);
  await leave(f, undefined, d.desk.id);
  const command = (await claimCommandOnce(handle.db, d.authorization, randomUUID(), true)).command!;
  expect(command.payload.kind).toBe('CHECKOUT');
  await handle.db.updateTable('task').set({ status: 'DONE', completed_at: new Date(), completed_by: admin })
   .where('room_id', '=', f.room).where('type', '=', 'CLEANING').execute();
  const input = { ...batch, manualFallback: true, rooms: [{ roomId: f.room, gender: 'MALE' }] };
  const key = randomUUID();
  const risk = await write('/card-batches', input, key);
  expect(risk.json()).toMatchObject({ code: 'CARD_RISK_CONFIRMATION_REQUIRED',
   details: { cardRisk: { rooms: [{ roomId: f.room, buildingName: syntheticLabel(f.building), roomNumber: '合成住宿操作' }] } },
  });
  const snapshot = risk.json<{ details: { cardRisk: { snapshot: string } } }>().details.cardRisk.snapshot;
  const confirmed = { ...input, confirmCardRisk: { snapshot, confirmed: true } };
  const result = await write('/card-batches', confirmed, key);
  expect(result.statusCode, result.body).toBe(201);
  expect(CardBatchResponseSchema.parse(result.json())).toMatchObject({
   batch: { rooms: [{ roomId: f.room, canDepart: true }] }, checkoutWarning: { roomIds: [f.room] },
  });
  expect((await intents(f.room))[0]).toMatchObject({ state: 'CLAIMED', commandId: command.id });
  await recordDeviceCommandResult(handle.db, d.authorization, command.id, randomUUID(),
   { kind: 'CHECKOUT', outcome: 'SUCCESS', errorCode: null });
  expect((await write('/card-batches', confirmed, key)).json()).toEqual(result.json());
  expect((await register(f.room, 'create')).json()).toMatchObject({ checkoutWarning: { roomIds: [f.room] } });
  await applyDeviceCommandResult(handle.db, command.id);
  const applied = await register(f.room, 'create');
  expect(applied.statusCode, applied.body).toBe(201);
  expect(applied.json()).not.toHaveProperty('checkoutWarning');
 });

 it.each(['create', 'add'] as const)('LED-02 KEY-09 %s 注销已回报结果未知，处理回报后仍提示重制', async action => {
  const f = await arrived(), d = await device(f.building);
  await leave(f, undefined, d.desk.id);
  const command = (await claimCommandOnce(handle.db, d.authorization, randomUUID(), true)).command!;
  await recordDeviceCommandResult(handle.db, d.authorization, command.id, randomUUID(),
   { kind: 'CHECKOUT', outcome: 'UNKNOWN', errorCode: 'NETWORK_TIMEOUT' });
  await applyDeviceCommandResult(handle.db, command.id);
  const result = await register(f.room, action);
  expect(result.statusCode, result.body).toBe(action === 'create' ? 201 : 200);
  expect(CardBatchResponseSchema.parse(result.json()).checkoutWarning?.roomIds).toEqual([f.room]);
 });

 it.each(['create', 'add'] as const)('%s 过期补登记不影响今天排队或已领取的整房注销', async action => {
  const f = await arrived(), d = await device(f.building);
  await leave(f, undefined, d.desk.id);
  const queued = (await intents(f.room))[0]!;
  expect(queued.state).toBe('PENDING');
  for (const state of ['PENDING', 'CLAIMED']) {
   const result = await register(f.room, action, true);
   expect(result.statusCode, result.body).toBe(action === 'create' ? 201 : 200);
   expect(result.json()).toMatchObject({ batch: { status: 'overdue', needsReview: true, rooms: [{ stayId: null }] } });
   expect((await intents(f.room))[0]).toMatchObject({ id: queued.id, commandId: queued.commandId, state });
   if (state === 'PENDING') {
    expect((await claimCommandOnce(handle.db, d.authorization, randomUUID(), true)).command?.id).toBe(queued.commandId);
   }
  }
 });

 it('LED-07 关联同房的未到期导入记录不改变退房核对快照和命令领取', async () => {
  const f = await arrived(), d = await device(f.building);
  await leave(f, undefined, d.desk.id);
  const queued = (await intents(f.room))[0]!;
  expect(queued.state).toBe('PENDING');
  const preview = async () => RoomCheckoutPreviewSchema.parse((await read('/rooms/' + f.room + '/lock-checkout-preview')).json());
  const before = await preview();
  const id = randomUUID();
  await handle.db.insertInto('card_batch').values({
   id, source: 'IMPORT', import_fingerprint: digest(id), imported_issuer_name: '合成制卡人',
   recipient_name: batch.recipientName, headcount: null, card_count: batch.cardCount, purpose: 'GUEST',
   expires_on: day(1), team_name: '', remarks: '', issued_by: actor, returned_count: 0,
  }).execute();
  await handle.db.insertInto('card_batch_room').values({ id: randomUUID(), batch_id: id, room_id: f.room, stay_id: null }).execute();
  expect((await preview()).impact).toEqual(before.impact);
  expect((await claimCommandOnce(handle.db, d.authorization, randomUUID(), true)).command?.id).toBe(queued.commandId);
 });

 it('未收批次需确认，部分收回后领取命令时重新核对，已注销不再提示', async () => {
  const f = await arrived(), d = await device(f.building);
  const saved = CardBatchResponseSchema.parse((await register(f.room, 'create')).json()).batch;
  const p = await departure(f);
  expect(p.impact.unboundCardCount).toBe(3);
  const path = '/reservations/' + f.id + '/stays/check-out';
  const desk = { roomId: f.room, deskId: d.desk.id };
  expect((await write(path, { ...p.body, deviceCheckouts: [desk] })).json())
   .toMatchObject({ code: 'ROOM_CHECKOUT_CONFIRMATION_REQUIRED' });
  const sent = await write(path, { ...p.body, deviceCheckouts: [{ ...desk, impactConfirmation: confirmation(p.impact) }] });
  expect(sent.statusCode, sent.body).toBe(200);
  const queued = (await intents(f.room))[0]!;
  expect(queued.state).toBe('PENDING');
  const returns = '/card-batches/' + saved.id + '/returns';
  expect((await write(returns, { count: 1, expectedReturnedCount: 0 })).statusCode).toBe(200);
  expect((await claimCommandOnce(handle.db, d.authorization, randomUUID(), true)).command).toBeNull();
  expect(await handle.db.selectFrom('device_command').select('business_error').where('id', '=', queued.commandId!)
   .executeTakeFirst()).toEqual({ business_error: 'ROOM_CHECKOUT_CONFIRMATION_STALE' });
  const preview = async () => RoomCheckoutPreviewSchema.parse((await read('/rooms/' + f.room + '/lock-checkout-preview')).json());
  expect((await preview()).impact.unboundCardCount).toBe(2);
  expect((await write(returns, { count: 0, expectedReturnedCount: 1, markedDisabledInLock: true,
   expectedRoomLinkIds: saved.rooms.map(room => room.linkId) })).statusCode).toBe(200);
  expect((await preview()).impact.unboundCardCount).toBe(0);
 });
});

describe('KEY-09 whole-room checkout impact confirmation',()=>{
 it('departure and room previews expose later stay cards and unbound physical facts',async()=>{const f=await arrived();await laterBooking(f);const d=await device(f.building);await unbound(f,d);const p=await departure(f);expect(p.impact).toMatchObject({otherStayCardCount:1,unboundCardCount:1,snapshot:expect.stringMatching(/^[a-f0-9]{64}$/)});await leave(f);const room=await read(`/rooms/${f.room}/lock-checkout-preview`);expect(room.json<{impact:Impact}>().impact).toEqual(p.impact);});
 it('automatic dispatch without explicit affected-card confirmation rejects before departure',async()=>{const f=await arrived();await laterBooking(f);const d=await device(f.building),p=await departure(f);const r=await write(`/reservations/${f.id}/stays/check-out`,{...p.body,deviceCheckouts:[{roomId:f.room,deskId:d.desk.id}]});expect(r.statusCode,r.body).toBe(409);expect(r.json()).toMatchObject({code:'ROOM_CHECKOUT_CONFIRMATION_REQUIRED'});expect((await handle.db.selectFrom('room_stay').select('actual_check_out_at').where('id','=',f.stay).executeTakeFirstOrThrow()).actual_check_out_at).toBeNull();expect(await intents(f.room)).toEqual([]);});
 it('explicit confirmation permits real claim/result and records every affected card as ROOM_CHECKOUT',async()=>{const f=await arrived(),b=await laterBooking(f),d=await device(f.building),physical=await unbound(f,d),p=await departure(f);const r=await write(`/reservations/${f.id}/stays/check-out`,{...p.body,deviceCheckouts:[{roomId:f.room,deskId:d.desk.id,impactConfirmation:confirmation(p.impact)}]});expect(r.statusCode,r.body).toBe(200);const intent=(await intents(f.room))[0]!;expect((await claimCommandOnce(handle.db,d.authorization,randomUUID(),true)).command?.id).toBe(intent.commandId);await recordDeviceCommandResult(handle.db,d.authorization,intent.commandId!,randomUUID(),{kind:'CHECKOUT',outcome:'SUCCESS',errorCode:null});await applyDeviceCommandResult(handle.db,intent.commandId!);expect((await handle.db.selectFrom('key_card').select('state').where('id','=',b.card).executeTakeFirstOrThrow()).state).toBe('REVOKED');expect(await handle.db.selectFrom('key_card_event').select('id').where('key_card_id','=',b.card).where('type','=','ROOM_CHECKOUT').execute()).toHaveLength(1);expect((await handle.db.selectFrom('device_command_card').select('voided_checkout_intent_id').where('command_id','=',physical).executeTakeFirstOrThrow()).voided_checkout_intent_id).toBe(intent.id);});
 it('same-count replacement and a version change both invalidate the affected-card snapshot',async()=>{const f=await arrived(),b=await laterBooking(f),d=await device(f.building);let p=await departure(f);const send=(snapshot:Impact)=>write(`/reservations/${f.id}/stays/check-out`,{...p.body,deviceCheckouts:[{roomId:f.room,deskId:d.desk.id,impactConfirmation:confirmation(snapshot)}]});await handle.db.updateTable('key_card').set({state:'LOST',version:2}).where('id','=',b.card).execute();expect((await send(p.impact)).json()).toMatchObject({code:'ROOM_CHECKOUT_CONFIRMATION_STALE'});p=await departure(f);await handle.db.updateTable('key_card').set({state:'RETURNED',version:3}).where('id','=',b.card).execute();await handle.db.insertInto('key_card').values({id:randomUUID(),room_stay_id:b.stay,room_id:f.room,lock_code_snapshot:f.room,source:'DEVICE',issue_kind:'COPY',chip_serial:randomUUID(),valid:`[${day(3)}T00:00:00+08:00,${day(5)}T12:00:00+08:00)`,issued_by:actor}).execute();const next=await departure(f);expect(next.impact.otherStayCardCount).toBe(p.impact.otherStayCardCount);expect(next.impact.snapshot).not.toBe(p.impact.snapshot);expect((await send(p.impact)).json()).toMatchObject({code:'ROOM_CHECKOUT_CONFIRMATION_STALE'});});
 it('a physical fact arriving after authorization cancels the queued whole-room action before claim',async()=>{const f=await arrived();await laterBooking(f);const d=await device(f.building),p=await departure(f);const r=await write(`/reservations/${f.id}/stays/check-out`,{...p.body,deviceCheckouts:[{roomId:f.room,deskId:d.desk.id,impactConfirmation:confirmation(p.impact)}]});expect(r.statusCode,r.body).toBe(200);const intent=(await intents(f.room))[0]!;await unbound(f,d);expect((await claimCommandOnce(handle.db,d.authorization,randomUUID(),true)).command).toBeNull();expect((await intents(f.room))[0]!.state).toBe('CANCELLED');expect(await handle.db.selectFrom('device_command').select(['state','business_error']).where('id','=',intent.commandId!).executeTakeFirstOrThrow()).toMatchObject({state:'FAILED',business_error:'ROOM_CHECKOUT_CONFIRMATION_STALE'});expect((await handle.db.selectFrom('key_card').select('state').where('id','=',f.card).executeTakeFirstOrThrow()).state).toBe('ISSUED');});
 it('waiting-intent dispatch and manual completion independently require the current impact confirmation',async()=>{const f=await arrived();await laterBooking(f);const d=await device(f.building);await leave(f);const intent=(await intents(f.room))[0]!,p=RoomCheckoutPreviewSchema.parse((await read(`/rooms/${f.room}/lock-checkout-preview`)).json()),impact=p.impact;
  const path=`/rooms/${f.room}/checkout-intents/${intent.id}/dispatch`;expect((await write(path,{expectedVersion:intent.version,deskId:d.desk.id})).json()).toMatchObject({code:'ROOM_CHECKOUT_CONFIRMATION_REQUIRED'});expect((await write(path,{expectedVersion:intent.version,deskId:d.desk.id,impactConfirmation:{snapshot:'0'.repeat(64),confirmed:true}})).json()).toMatchObject({code:'ROOM_CHECKOUT_CONFIRMATION_STALE'});
  const manual={snapshot:p.snapshot,confirmedPerformed:true,reason:'合成已在线下完成整房注销'};expect((await write(`/rooms/${f.room}/confirm-lock-checkout`,manual)).json()).toMatchObject({code:'ROOM_CHECKOUT_CONFIRMATION_REQUIRED'});expect((await write(`/rooms/${f.room}/confirm-lock-checkout`,{...manual,impactConfirmation:{snapshot:'0'.repeat(64),confirmed:true}})).json()).toMatchObject({code:'ROOM_CHECKOUT_CONFIRMATION_STALE'});expect((await write(`/rooms/${f.room}/confirm-lock-checkout`,{...manual,impactConfirmation:confirmation(impact)})).statusCode).toBe(200);
 });
});

async function sameRoomStay(f:Awaited<ReturnType<typeof arrived>>){
 const stay=randomUUID(),person=randomUUID(),member=randomUUID(),occupant=randomUUID(),card=randomUUID(),at=new Date(Date.now()-1000);
 await handle.db.transaction().execute(async db=>{
  await db.insertInto('person').values({id:person,name:'合成同房批量',gender:'MALE'}).execute();
  await db.insertInto('reservation_member').values({id:member,reservation_id:f.id,person_id:person,name_snapshot:'合成同房批量',gender_snapshot:'MALE',during:range}).execute();
  await db.insertInto('room_stay').values({id:stay,reservation_id:f.id,room_id:f.room,during:range,exclusive:false,gender_key:'MALE',status:'IN_HOUSE',actual_check_in_at:at}).execute();
  await db.insertInto('room_stay_occupant').values({id:occupant,reservation_id:f.id,room_stay_id:stay,room_id:f.room,member_id:member,person_id:person,bed_id:f.beds[2]!,during:range,active:true,actual_check_in_at:at}).execute();
  await db.insertInto('person_hold').values({id:randomUUID(),occupant_id:occupant,person_id:person,during:range,active:true}).execute();
  await db.insertInto('bed_hold').values({id:randomUUID(),room_stay_id:stay,room_id:f.room,bed_id:f.beds[2]!,occupant_id:occupant,during:range,active:true}).execute();
  await db.insertInto('key_card').values({id:card,room_stay_id:stay,room_id:f.room,lock_code_snapshot:f.room,source:'DEVICE',issue_kind:'COPY',chip_serial:randomUUID(),valid:`[${day(-1)}T00:00:00+08:00,${day(3)}T12:00:00+08:00)`,issued_by:actor}).execute();
 });return {stay,card};
}
describe('KEY-09 departure scope and upgrade compatibility',()=>{
 it('one same-room batch excludes both actual departing stays but never the future order',async()=>{
  const f=await arrived(),second=await sameRoomStay(f),b=await laterBooking(f),d=await device(f.building);
  const r=ReservationResponseSchema.parse((await read(`/reservations/${f.id}`)).json()).reservation,selections=r.stays.map(stay=>({scope:'ROOM',stayId:stay.id,expectedStayVersion:stay.version})),occurrence={kind:'NOW'};
  const p=await write(`/reservations/${f.id}/departure-device-preview`,{operation:'CHECK_OUT',expectedVersion:r.version,selections,occurrence});expect(p.statusCode,p.body).toBe(200);
  const impact=p.json<{rooms:{impact:Impact}[]}>().rooms[0]!.impact;expect(impact.otherStayCardCount).toBe(1);
  const out=await write(`/reservations/${f.id}/stays/check-out`,{expectedVersion:r.version,selections:selections.map(s=>({...s,returnCardIds:[],capacityDisposition:'RELEASE'})),occurrence,deviceCheckouts:[{roomId:f.room,deskId:d.desk.id,impactConfirmation:confirmation(impact)}]});expect(out.statusCode,out.body).toBe(200);
  const intent=(await intents(f.room))[0]!;expect((await handle.db.selectFrom('room_checkout_intent').select('departing_stay_ids').where('id','=',intent.id).executeTakeFirstOrThrow()).departing_stay_ids).toEqual([f.stay,second.stay].sort());
  await expect(handle.db.updateTable('room_checkout_intent').set({departing_stay_ids:[b.stay]}).where('id','=',intent.id).execute()).rejects.toMatchObject({code:'23514'});
  expect((await claimCommandOnce(handle.db,d.authorization,randomUUID(),true)).command?.id).toBe(intent.commandId);
 });
 it('an originally empty impact still becomes stale when another card arrives before claim',async()=>{
  const f=await arrived(),d=await device(f.building),p=await departure(f);expect(p.impact.otherStayCardCount).toBe(0);
  const before=await sql<{clock:Date;statement:Date;last_seen_at:Date|null;adapter_state:string;revoked_at:Date|null}>`select clock_timestamp() as clock,statement_timestamp() as statement,last_seen_at,adapter_state,revoked_at from device where id=${d.device.id}::uuid`.execute(handle.db);
  const out=await write(`/reservations/${f.id}/stays/check-out`,{...p.body,deviceCheckouts:[{roomId:f.room,deskId:d.desk.id}]});expect(out.statusCode,out.body).toBe(200);
  const queued=(await intents(f.room))[0]!,after=await sql<{clock:Date;statement:Date;last_seen_at:Date|null;adapter_state:string;revoked_at:Date|null}>`select clock_timestamp() as clock,statement_timestamp() as statement,last_seen_at,adapter_state,revoked_at from device where id=${d.device.id}::uuid`.execute(handle.db);
  const command=queued.commandId?await handle.db.selectFrom('device_command').select(['state','claimed_at','business_error']).where('id','=',queued.commandId).executeTakeFirst():null;
  const diagnostic=JSON.stringify({before:before.rows[0],after:after.rows[0],intent:{state:queued.state,commandId:queued.commandId},command});
  expect(queued.state,diagnostic).toBe('PENDING');expect(command?.state,diagnostic).toBe('PENDING');
  await laterBooking(f);expect((await claimCommandOnce(handle.db,d.authorization,randomUUID(),true)).command).toBeNull();expect((await intents(f.room))[0]!.state).toBe('CANCELLED');
 });
 it('a legacy PENDING context with affected cards is cancelled instead of gaining new authority',async()=>{
  const f=await arrived();await laterBooking(f);const d=await device(f.building);await leave(f);const intent=(await intents(f.room))[0]!,commandId=randomUUID();
  await handle.db.transaction().execute(async tx=>{
   await tx.insertInto('device_command').values({id:commandId,desk_id:d.desk.id,target_device_id:d.device.id,actor_id:actor,room_id:f.room,room_stay_id:null,key_card_id:null,kind:'CHECKOUT',payload:{kind:'CHECKOUT',lockCode:f.room},context:{kind:'CHECKOUT',intentId:intent.id}}).execute();
   await tx.updateTable('room_checkout_intent').set({desk_id:d.desk.id,command_id:commandId}).where('id','=',intent.id).execute();
  });
  expect((await claimCommandOnce(handle.db,d.authorization,randomUUID(),true)).command).toBeNull();expect((await intents(f.room))[0]!.state).toBe('CANCELLED');
  expect(await handle.db.selectFrom('device_command').select(['state','business_state','business_error']).where('id','=',commandId).executeTakeFirstOrThrow()).toEqual({state:'FAILED',business_state:'NO_CHANGE',business_error:'ROOM_CHECKOUT_CONFIRMATION_REQUIRED'});
 });
 it('an explicitly supplied stale confirmation rejects even when the current impact counts are zero',async()=>{
  const f=await arrived(),d=await device(f.building),p=await departure(f);expect(p.impact).toMatchObject({otherStayCardCount:0,unboundCardCount:0});
  const out=await write(`/reservations/${f.id}/stays/check-out`,{...p.body,deviceCheckouts:[{roomId:f.room,deskId:d.desk.id,impactConfirmation:{snapshot:'0'.repeat(64),confirmed:true}}]});expect(out.statusCode).toBe(409);expect(out.json()).toMatchObject({code:'ROOM_CHECKOUT_CONFIRMATION_STALE'});
 });
 it('legacy CLAIMED context accepts a real success receipt and applies its immutable capture exactly once',async()=>{
  const f=await arrived(),d=await device(f.building);await leave(f);
  await handle.db.transaction().execute(async tx=>{await lockReservationRooms(tx,[f.room]);await cancelPendingRoomCheckouts(tx,[f.room]);});
  const id=randomUUID(),commandId=randomUUID(),card=await handle.db.selectFrom('key_card').select(['id','version']).where('id','=',f.card).executeTakeFirstOrThrow();
  await handle.db.transaction().execute(async tx=>{
   await tx.insertInto('device_command').values({id:commandId,desk_id:d.desk.id,target_device_id:d.device.id,actor_id:actor,room_id:f.room,room_stay_id:null,key_card_id:null,kind:'CHECKOUT',state:'CLAIMED',claimed_at:sql<Date>`statement_timestamp()`,unknown_after:sql<Date>`statement_timestamp()+interval '360 seconds'`,payload:{kind:'CHECKOUT',lockCode:f.room},context:{kind:'CHECKOUT',intentId:id}}).execute();
   await tx.insertInto('room_checkout_intent').values({id,room_id:f.room,source_event_id:null,actor_id:actor,occurrence_kind:'NOW',desk_id:d.desk.id,command_id:commandId,execution_snapshot:{cards:[card],physical:[]},captured_at:sql<Date>`statement_timestamp()`}).execute();
  });
  await recordDeviceCommandResult(handle.db,d.authorization,commandId,randomUUID(),{kind:'CHECKOUT',outcome:'SUCCESS',errorCode:null});await applyDeviceCommandResult(handle.db,commandId);await applyDeviceCommandResult(handle.db,commandId);
  expect((await handle.db.selectFrom('key_card').select('state').where('id','=',f.card).executeTakeFirstOrThrow()).state).toBe('REVOKED');expect(await handle.db.selectFrom('key_card_event').select('id').where('key_card_id','=',f.card).where('type','=','ROOM_CHECKOUT').execute()).toHaveLength(1);
  expect((await handle.db.selectFrom('room_checkout_intent').select(['departing_stay_ids','completion_kind']).where('id','=',id).executeTakeFirstOrThrow())).toEqual({departing_stay_ids:[],completion_kind:'DEVICE'});
 });
});

describe('KEY-09 explicit recovery after pre-execution impact cancellation',()=>{
 it('creates a new confirmed intent and command while retaining the cancelled ancestor and idempotent receipt',async()=>{
  const f=await arrived(),b=await laterBooking(f),d=await device(f.building),p=await departure(f);
  expect((await write(`/reservations/${f.id}/stays/check-out`,{...p.body,deviceCheckouts:[{roomId:f.room,deskId:d.desk.id,impactConfirmation:confirmation(p.impact)}]})).statusCode).toBe(200);
  const original=(await intents(f.room))[0]!;
  await handle.db.updateTable('key_card').set({state:'LOST',version:sql<number>`version+1`}).where('id','=',b.card).execute();
  expect((await claimCommandOnce(handle.db,d.authorization,randomUUID(),true)).command).toBeNull();
  const cancelled=(await intents(f.room))[0]!,oldCommand=await handle.db.selectFrom('device_command').selectAll().where('id','=',original.commandId!).executeTakeFirstOrThrow();
  const preview=RoomCheckoutPreviewSchema.parse((await read(`/rooms/${f.room}/lock-checkout-preview`)).json()),key=randomUUID(),path=`/rooms/${f.room}/checkout-intents/${cancelled.id}/dispatch`,body={expectedVersion:cancelled.version,deskId:d.desk.id,impactConfirmation:confirmation(preview.impact)};
  const recovered=await write(path,body,key);expect(recovered.statusCode,recovered.body).toBe(200);
  const next=recovered.json<{intent:{id:string;commandId:string;previousIntentId:string}}>().intent;expect(next.id).not.toBe(cancelled.id);expect(next.commandId).not.toBe(original.commandId);expect(next.previousIntentId).toBe(cancelled.id);
  expect((await write(path,body,key)).json()).toEqual(recovered.json());expect((await write(path,body)).json()).toMatchObject({code:'STAY_STATE_CONFLICT'});
  const previous=(await read(`/rooms/${f.room}/checkout-intents`)).json<{intents:{id:string;retryable:boolean;replacementIntentId:string|null}[]}>().intents.find(i=>i.id===cancelled.id)!;expect(previous).toMatchObject({retryable:false,replacementIntentId:next.id});
  expect(await handle.db.selectFrom('device_command').selectAll().where('id','=',original.commandId!).executeTakeFirstOrThrow()).toEqual(oldCommand);
  expect((await claimCommandOnce(handle.db,d.authorization,randomUUID(),true)).command?.id).toBe(next.commandId);
  await recordDeviceCommandResult(handle.db,d.authorization,next.commandId,randomUUID(),{kind:'CHECKOUT',outcome:'SUCCESS',errorCode:null});await applyDeviceCommandResult(handle.db,next.commandId);
  expect((await handle.db.selectFrom('key_card').select('state').where('id','=',b.card).executeTakeFirstOrThrow()).state).toBe('REVOKED');
 });
});

describe('KEY-09 completed successor closes old dispatch authority',()=>{
 it('a manual room completion supersedes the cancelled device intent and prevents later redispatch',async()=>{
  const f=await arrived(),b=await laterBooking(f),d=await device(f.building),p=await departure(f);
  expect((await write(`/reservations/${f.id}/stays/check-out`,{...p.body,deviceCheckouts:[{roomId:f.room,deskId:d.desk.id,impactConfirmation:confirmation(p.impact)}]})).statusCode).toBe(200);
  await handle.db.updateTable('key_card').set({state:'LOST',version:sql<number>`version+1`}).where('id','=',b.card).execute();expect((await claimCommandOnce(handle.db,d.authorization,randomUUID(),true)).command).toBeNull();
  const cancelled=(await intents(f.room))[0]!,preview=RoomCheckoutPreviewSchema.parse((await read(`/rooms/${f.room}/lock-checkout-preview`)).json());
  expect((await write(`/rooms/${f.room}/confirm-lock-checkout`,{snapshot:preview.snapshot,impactConfirmation:confirmation(preview.impact),confirmedPerformed:true,reason:'合成已在线下完成整房注销'})).statusCode).toBe(200);
  const current=RoomCheckoutPreviewSchema.parse((await read(`/rooms/${f.room}/lock-checkout-preview`)).json());
  const redispatch=await write(`/rooms/${f.room}/checkout-intents/${cancelled.id}/dispatch`,{expectedVersion:cancelled.version,deskId:d.desk.id,impactConfirmation:confirmation(current.impact)});expect(redispatch.statusCode,redispatch.body).toBe(409);expect(redispatch.json()).toMatchObject({code:'STAY_STATE_CONFLICT'});
  expect((await intents(f.room)).find(i=>i.id===cancelled.id)?.retryable).toBe(false);
 });
});

describe('KEY-09 zero-impact recovery still requires new authorization',()=>{
 it('cannot redispatch a cancelled intent without a new confirmation after the other card is returned',async()=>{
  const f=await arrived(),b=await laterBooking(f),d=await device(f.building),p=await departure(f);
  expect((await write(`/reservations/${f.id}/stays/check-out`,{...p.body,deviceCheckouts:[{roomId:f.room,deskId:d.desk.id,impactConfirmation:confirmation(p.impact)}]})).statusCode).toBe(200);
  await handle.db.updateTable('key_card').set({state:'RETURNED',version:sql<number>`version+1`}).where('id','=',b.card).execute();expect((await claimCommandOnce(handle.db,d.authorization,randomUUID(),true)).command).toBeNull();
  const cancelled=(await intents(f.room))[0]!,preview=RoomCheckoutPreviewSchema.parse((await read(`/rooms/${f.room}/lock-checkout-preview`)).json());expect(preview.impact).toMatchObject({otherStayCardCount:0,unboundCardCount:0});
  const path=`/rooms/${f.room}/checkout-intents/${cancelled.id}/dispatch`,body={expectedVersion:cancelled.version,deskId:d.desk.id};
  const missing=await write(path,body);expect(missing.statusCode,missing.body).toBe(409);expect(missing.json()).toMatchObject({code:'ROOM_CHECKOUT_CONFIRMATION_REQUIRED',details:{roomId:f.room,impact:preview.impact}});
  expect(await handle.db.selectFrom('room_checkout_intent').select('id').where('previous_intent_id','=',cancelled.id).execute()).toEqual([]);
  expect((await write(path,{...body,impactConfirmation:{snapshot:'0'.repeat(64),confirmed:true}})).json()).toMatchObject({code:'ROOM_CHECKOUT_CONFIRMATION_STALE'});
  expect((await write(path,{...body,impactConfirmation:confirmation(preview.impact)})).statusCode).toBe(200);
 });
});

describe('KEY-09 pre-upgrade operation receipt compatibility',()=>{
 it('reads and replays an exact legacy successful DTO without granting new retry authority or executing again',async()=>{
  const f=await arrived();await leave(f);const preview=RoomCheckoutPreviewSchema.parse((await read(`/rooms/${f.room}/lock-checkout-preview`)).json()),key=randomUUID(),path=`/rooms/${f.room}/confirm-lock-checkout`,body={snapshot:preview.snapshot,confirmedPerformed:true,reason:'合成升级前已完成整房注销'};
  const done=await write(path,body,key);expect(done.statusCode,done.body).toBe(200);
  const legacy=done.json<{intent:Record<string,unknown>}>();delete legacy.intent.previousIntentId;delete legacy.intent.replacementIntentId;delete legacy.intent.retryable;
  await handle.db.updateTable('idempotency').set({response:asJson(legacy)}).where('actor_id','=',actor).where('key','=',key).execute();
  const receipt=await read(`/rooms/checkout-operations/${key}`);expect(receipt.statusCode).toBe(200);expect(receipt.json()).toMatchObject({state:'COMPLETED',body:{intent:{state:'COMPLETED',previousIntentId:null,replacementIntentId:null,retryable:false}}});
  const replay=await write(path,body,key);expect(replay.statusCode,replay.body).toBe(200);expect(RoomCheckoutResponseSchema.parse(replay.json()).intent).toMatchObject({state:'COMPLETED',previousIntentId:null,replacementIntentId:null,retryable:false});
  expect((await handle.db.selectFrom('idempotency').select('response').where('actor_id','=',actor).where('key','=',key).executeTakeFirstOrThrow()).response).toEqual(legacy);
  expect(await handle.db.selectFrom('key_card_event').select('id').where('key_card_id','=',f.card).where('type','=','ROOM_CHECKOUT').execute()).toHaveLength(1);
 });
});
