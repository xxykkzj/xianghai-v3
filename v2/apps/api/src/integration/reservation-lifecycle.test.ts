import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { withStayReasonContext } from '../stay-reasons.js';
import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { z } from 'zod';
import { personalDataServices } from '../personal-data.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { sql } from 'kysely';
import { createDatabase } from '@hms/db';
import { BuildingResponseSchema, DraftResponseSchema, FloorResponseSchema, ReservationResponseSchema, RoomResponseSchema, RoomTypeResponseSchema, StayOperationResponseSchema } from '@hms/contracts';
import { businessDateAt } from '@hms/domain';
import { cancelReservation, restoreReservation, markStayUnused, acknowledgeWarnings, clearBlacklist } from '../reservation-lifecycle.js';
import { createDevelopmentApplication } from '../dev-application.js';
import { reservationView } from '../reservation-read.js';
import type { ReservationChange, ReservationTransaction } from '../reservation-common.js';
const personalConfig=integrationPersonalDataConfig();
const personalData=personalDataServices(personalConfig);
const handle=createDatabase(inject('databaseUrl')); afterAll(()=>handle.destroy());
const actor='00000000-0000-4000-8000-000000000001'; const during='[2099-06-01,2099-06-03)';
async function command(body:(db:ReservationTransaction)=>Promise<ReservationChange>){return handle.db.transaction().execute(async db=>{const result=await withStayReasonContext(db,actor,personalData,{},()=>body(db));await sql`set constraints all immediate`.execute(db);return ReservationResponseSchema.parse(result.body).reservation;});}
async function fixture(mode:'PERSON'|'ROOM_BLOCK'='PERSON', states:('RESERVED'|'IN_HOUSE')[]=['RESERVED','RESERVED','RESERVED']) {
  return handle.db.transaction().execute(async db=>{
    const id=randomUUID(),building=randomUUID(),floor=randomUUID(),type=randomUUID();
    await db.insertInto('building').values({id:building,name:syntheticLabel(building),key_mode:'NONE'}).execute();
    await db.insertInto('floor').values({id:floor,building_id:building,name:syntheticLabel(floor)}).execute();
    await db.insertInto('room_type').values({id:type,name:syntheticLabel(type),default_bed_count:2,gender_policy:'ANY'}).execute();
    await db.insertInto('reservation').values({id,reference:id,source:'FRONT_DESK',mode,during,created_by:actor}).execute();
    const rows=[];
    for(const [i,status] of states.entries()){
      const room=randomUUID(),member=randomUUID(),person=randomUUID(),stay=randomUUID(),occupant=randomUUID(),beds=[randomUUID(),randomUUID()];
      await db.insertInto('room').values({id:room,building_id:building,floor_id:floor,room_type_id:type,number:`合成${i}`,kind:'GUEST'}).execute();
      await db.insertInto('bed').values(beds.map((bed,n)=>({id:bed,room_id:room,label:`合成${n}`}))).execute();
      const name=`合成${id.slice(0,8)}来客${i}`;
      await db.insertInto('person').values({id:person,name,gender:'MALE'}).execute();
      await db.insertInto('reservation_member').values({id:member,reservation_id:id,person_id:person,name_snapshot:name,gender_snapshot:'MALE',during}).execute();
      const actual=status==='IN_HOUSE'?new Date('2099-06-01T02:00:00Z'):null;
      await db.insertInto('room_stay').values({id:stay,reservation_id:id,room_id:room,during,status,exclusive:mode==='ROOM_BLOCK',gender_key:'MALE',actual_check_in_at:actual}).execute();
      if(mode==='PERSON'){
        await db.insertInto('room_stay_occupant').values({id:occupant,room_stay_id:stay,reservation_id:id,member_id:member,person_id:person,room_id:room,bed_id:beds[0]!,during,actual_check_in_at:actual}).execute();
        await db.insertInto('person_hold').values({id:randomUUID(),occupant_id:occupant,person_id:person,during,active:true}).execute();
      }
      await db.insertInto('bed_hold').values((mode==='ROOM_BLOCK'?beds:[beds[0]!]).map(bed=>({id:randomUUID(),room_stay_id:stay,room_id:room,bed_id:bed,occupant_id:mode==='PERSON'?occupant:null,during,active:true}))).execute();
      rows.push({room,member,person,stay,occupant,beds,name});
    }
    return {id,rows};
  });
}
async function putCard(stayId:string,roomId:string){return handle.db.insertInto('key_card').values({id:randomUUID(),room_stay_id:stayId,room_id:roomId,valid:'[2099-06-01T00:00:00Z,2099-06-03T00:00:00Z)',issue_kind:'NEW',source:'MANUAL'}).returning('id').executeTakeFirstOrThrow();}
describe('RES-03 RES-04 RES-05 lifecycle on real PostgreSQL',()=>{
  it('RES-04 preserves actual occupancy while cancelling only future stays and their members',async()=>{
    const f=await fixture('PERSON',['IN_HOUSE','RESERVED']); const current=f.rows[0]!,future=f.rows[1]!;
    const cancelled=await command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:1,reason:'合成取消'}));
    expect(cancelled.status).toBe('PARTIALLY_CANCELLED');expect(cancelled.stays.find(s=>s.id===current.stay)?.status).toBe('IN_HOUSE');expect(cancelled.stays.find(s=>s.id===future.stay)?.status).toBe('CANCELLED');
    expect(cancelled.members.find(m=>m.id===current.member)?.status).toBe('ACTIVE');expect(cancelled.members.find(m=>m.id===future.member)?.status).toBe('CANCELLED');
    expect(await handle.db.selectFrom('bed_hold').select('id').where('room_stay_id','=',current.stay).where('active','=',true).execute()).toHaveLength(1);
    expect(await handle.db.selectFrom('bed_hold').select('id').where('room_stay_id','=',future.stay).where('active','=',true).execute()).toHaveLength(0);
    const restored=await command(db=>restoreReservation(db,f.id,actor,{expectedVersion:cancelled.version,cancellationEventId:cancelled.lastCancellationEventId!}));
    expect(restored.status).toBe('ACTIVE');expect(restored.stays.find(s=>s.id===current.stay)?.status).toBe('IN_HOUSE');expect(restored.stays.find(s=>s.id===future.stay)?.status).toBe('RESERVED');
    expect(await handle.db.selectFrom('room_stay_occupant').select(['id','active','bed_id']).where('id','=',future.occupant).executeTakeFirst()).toEqual({id:future.occupant,active:true,bed_id:future.beds[0]});
    expect(await handle.db.selectFrom('person_hold').select('id').where('occupant_id','=',future.occupant).where('active','=',true).execute()).toHaveLength(1);
  });
  it('RES-04 RES-05 three-room block never restores the independently unused room and restores original identities plus new beds',async()=>{
    const f=await fixture('ROOM_BLOCK');const unused=f.rows[0]!,keep=f.rows[1]!;
    const first=await command(db=>markStayUnused(db,f.id,unused.stay,actor,{expectedVersion:1,reason:'合成未使用'}));
    const cancelled=await command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:first.version,reason:'合成取消'}));
    const added=randomUUID();await handle.db.insertInto('bed').values({id:added,room_id:keep.room,label:'合成增床'}).execute();
    const restored=await command(db=>restoreReservation(db,f.id,actor,{expectedVersion:cancelled.version,cancellationEventId:cancelled.lastCancellationEventId!}));
    expect(restored.status).toBe('ACTIVE');expect(restored.stays.find(s=>s.id===unused.stay)?.status).toBe('UNUSED');expect(restored.stays.find(s=>s.id===keep.stay)?.status).toBe('RESERVED');
    const holds=await handle.db.selectFrom('bed_hold').select('bed_id').where('room_stay_id','=',keep.stay).where('active','=',true).execute();expect(holds.map(h=>h.bed_id)).toContain(added);expect(holds).toHaveLength(3);
    expect(await handle.db.selectFrom('room_stay_occupant').select('id').where('reservation_id','=',f.id).execute()).toEqual([]);
  });
  it('RES-05 restoration rejects new room conflicts atomically without reviving any candidate',async()=>{
    const f=await fixture('ROOM_BLOCK',['RESERVED','RESERVED']);const cancelled=await command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:1,reason:'合成取消'}));
    const other=randomUUID(),stay=randomUUID(),room=f.rows[1]!;
    await handle.db.transaction().execute(async db=>{await db.insertInto('reservation').values({id:other,reference:other,source:'FRONT_DESK',mode:'ROOM_BLOCK',during}).execute();await db.insertInto('room_stay').values({id:stay,reservation_id:other,room_id:room.room,during,exclusive:true,gender_key:'MALE'}).execute();await db.insertInto('bed_hold').values(room.beds.map(bed=>({id:randomUUID(),room_stay_id:stay,room_id:room.room,bed_id:bed,during,active:true}))).execute();});
    await expect(command(db=>restoreReservation(db,f.id,actor,{expectedVersion:cancelled.version,cancellationEventId:cancelled.lastCancellationEventId!}))).rejects.toMatchObject({code:'ALLOCATION_CONFLICT'});
    const persisted=(await reservationView(handle.db,f.id)).reservation;expect(persisted.status).toBe('CANCELLED');expect(persisted.version).toBe(cancelled.version);expect(persisted.stays.every(s=>s.status==='CANCELLED')).toBe(true);
  });
  it('RES-03 card guards reject cancellation and unused without mutation, and wrong cancellation batch cannot restore',async()=>{
    const f=await fixture('PERSON',['RESERVED']);const row=f.rows[0]!;const card=await putCard(row.stay,row.room);
    await expect(command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:1,reason:'合成取消'}))).rejects.toMatchObject({code:'CARD_RETURN_REQUIRED'});
    await expect(command(db=>markStayUnused(db,f.id,row.stay,actor,{expectedVersion:1,reason:'合成未使用'}))).rejects.toMatchObject({code:'CARD_RETURN_REQUIRED'});
    await handle.db.updateTable('key_card').set({state:'RETURNED'}).where('id','=',card.id).execute();
    const cancelled=await command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:1,reason:'合成取消'}));
    await expect(command(db=>restoreReservation(db,f.id,actor,{expectedVersion:cancelled.version,cancellationEventId:randomUUID()}))).rejects.toMatchObject({code:'RESERVATION_STATE_CONFLICT'});
  });
  it('C2 RES-01 acknowledges current roster warnings without allocating people or accepting arbitrary IDs',async()=>{
    const f=await fixture('ROOM_BLOCK',['RESERVED']);const person=f.rows[0]!.person,other=randomUUID();
    await handle.db.transaction().execute(async db=>{await db.insertInto('reservation').values({id:other,reference:other,source:'TEAM',mode:'ROOM_BLOCK',during}).execute();await db.insertInto('reservation_member').values({id:randomUUID(),reservation_id:other,person_id:person,name_snapshot:'合成课程成员',gender_snapshot:'MALE',during}).execute();});
    const view=(await reservationView(handle.db,f.id)).reservation;expect(view.warnings).toHaveLength(1);
    await expect(command(db=>acknowledgeWarnings(db,f.id,actor,{expectedVersion:1,warningIds:['not-a-current-warning']}))).rejects.toMatchObject({code:'VALIDATION_ERROR'});
    const saved=await command(db=>acknowledgeWarnings(db,f.id,actor,{expectedVersion:1,warningIds:[view.warnings[0]!.id]}));expect(saved.warnings[0]?.acknowledged).toBe(true);expect(saved.version).toBe(2);
    expect(await handle.db.selectFrom('person_hold').select('id').where('person_id','=',person).execute()).toEqual([]);
  });
  it('IDC-03 PPL-03 clearance applies to only the selected member and current match IDs',async()=>{
    const f=await fixture('PERSON',['RESERVED','RESERVED']);const first=f.rows[0]!,second=f.rows[1]!;const hit=randomUUID();
    await handle.db.insertInto('blacklist_entry').values({id:hit,name:first.name,reason:'合成须核对'}).execute();
    const saved=await command(db=>clearBlacklist(db,{personalData},f.id,first.member,actor,{expectedVersion:1,expectedPersonVersion:1,expectedMatches:[{id:hit,version:1,kind:'POSSIBLE'}],reason:'合成管理员核对'}));expect(saved.members.find(m=>m.id===first.member)?.blacklistCleared).toBe(true);expect(saved.members.find(m=>m.id===second.member)?.blacklistCleared).toBe(false);
    await handle.db.insertInto('blacklist_entry').values({id:randomUUID(),name:first.name,reason:'合成新命中'}).execute();
    expect((await reservationView(handle.db,f.id)).reservation.members.find(m=>m.id===first.member)?.blacklistCleared).toBe(false);
  });
  it('RES-04 ROOM_BLOCK partial cancellation retains the roster because it does not infer individual occupancy',async()=>{
    const f=await fixture('ROOM_BLOCK',['IN_HOUSE','RESERVED']);
    const cancelled=await command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:1,reason:'合成取消'}));
    expect(cancelled.status).toBe('PARTIALLY_CANCELLED');expect(cancelled.members.every(m=>m.status==='ACTIVE')).toBe(true);
    expect(cancelled.stays.map(s=>s.status).sort()).toEqual(['CANCELLED','IN_HOUSE']);
    expect(await handle.db.selectFrom('room_stay_occupant').select('id').where('reservation_id','=',f.id).execute()).toEqual([]);
  });
  it('RES-05 restoring a shared stay keeps its original bed and rejects a conflict even when another bed is free',async()=>{
    const f=await fixture('PERSON',['RESERVED']);const row=f.rows[0]!;
    const cancelled=await command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:1,reason:'合成取消'}));
    await handle.db.transaction().execute(async db=>{
      const id=randomUUID(),member=randomUUID(),person=randomUUID(),stay=randomUUID(),occupant=randomUUID();
      await db.insertInto('person').values({id:person,name:`合成替客${person.slice(0,8)}`,gender:'MALE'}).execute();
      await db.insertInto('reservation').values({id,reference:id,source:'TEAM',mode:'PERSON',during}).execute();
      await db.insertInto('reservation_member').values({id:member,reservation_id:id,person_id:person,name_snapshot:'合成替客',gender_snapshot:'MALE',during}).execute();
      await db.insertInto('room_stay').values({id:stay,reservation_id:id,room_id:row.room,during,exclusive:false,gender_key:'MALE'}).execute();
      await db.insertInto('room_stay_occupant').values({id:occupant,room_stay_id:stay,reservation_id:id,member_id:member,person_id:person,room_id:row.room,bed_id:row.beds[0]!,during}).execute();
      await db.insertInto('bed_hold').values({id:randomUUID(),room_stay_id:stay,room_id:row.room,bed_id:row.beds[0]!,occupant_id:occupant,during,active:true}).execute();
      await db.insertInto('person_hold').values({id:randomUUID(),occupant_id:occupant,person_id:person,during,active:true}).execute();
    });
    await expect(command(db=>restoreReservation(db,f.id,actor,{expectedVersion:cancelled.version,cancellationEventId:cancelled.lastCancellationEventId!}))).rejects.toMatchObject({code:'ALLOCATION_CONFLICT'});
    const old=await handle.db.selectFrom('room_stay_occupant').select(['id','bed_id','active']).where('id','=',row.occupant).executeTakeFirst();
    expect(old).toEqual({id:row.occupant,bed_id:row.beds[0],active:false});
  });
  it('RES-04 repeated cancellation is a no-op and stale commands do not create another event',async()=>{
    const f=await fixture('PERSON',['RESERVED']);
    const cancelled=await command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:1,reason:'合成取消'}));
    const repeated=await command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:cancelled.version,reason:'合成重复取消'}));
    expect(repeated.version).toBe(cancelled.version);expect(repeated.lastCancellationEventId).toBe(cancelled.lastCancellationEventId);
    await expect(command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:1,reason:'合成旧版本'}))).rejects.toMatchObject({code:'STALE_VERSION'});
    expect(await handle.db.selectFrom('reservation_event').select('id').where('reservation_id','=',f.id).where('type','=','CANCELLED').execute()).toHaveLength(1);
  });

});


describe('RES-04 RES-05 IDC-03 lifecycle HTTP authorization and replay',()=>{
  const origin='http://127.0.0.1:5173';
  type Identity={cookie:string;csrf:string};
  let app:Awaited<ReturnType<typeof createDevelopmentApplication>>;
  let admin:Identity,front:Identity;
  async function login(staffId:string):Promise<Identity>{
    const result=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId}});
    expect(result.statusCode).toBe(201);return {cookie:result.cookies.map(c=>`${c.name}=${c.value}`).join('; '),csrf:result.json<{csrfToken:string}>().csrfToken};
  }
  function write(url:string,payload:object,who:Identity=front,key=randomUUID()){
    return app.app.inject({method:'POST',url:'/api'+url,payload,headers:{origin,cookie:who.cookie,'x-csrf-token':who.csrf,'idempotency-key':key}});
  }
  beforeAll(async()=>{
    app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin,secureCookies:false,developmentKey:'synthetic-lifecycle-session-key-32-bytes',personalData:personalConfig});
    admin=await login(actor);front=await login('00000000-0000-4000-8000-000000000002');
  });
  afterAll(async()=>{await app?.close();});
  it('RES-04 INV-04 FIELD-1 same room current actual stay survives cancellation of another D+7 order with every current fact unchanged', async () => {
    const today = businessDateAt(new Date());
    const day = (offset: number) => { const value = new Date(`${today}T00:00:00Z`); value.setUTCDate(value.getUTCDate() + offset); return value.toISOString().slice(0, 10); };
    const suffix = syntheticLabel();
    const buildingResponse = await write('/buildings', { name: `合成未来取消楼${suffix}`, keyMode: 'NONE' }, admin);
    expect(buildingResponse.statusCode).toBe(201);
    const building = BuildingResponseSchema.parse(buildingResponse.json()).building;
    const floorResponse = await write('/floors', { buildingId: building.id, name: '合成一层', sortOrder: 1 }, admin);
    expect(floorResponse.statusCode).toBe(201);
    const floor = FloorResponseSchema.parse(floorResponse.json()).floor;
    const typeResponse = await write('/room-types', { name: `合成未来取消单床${suffix}`, defaultBedCount: 1, genderPolicy: 'ANY', referencePriceCents: null }, admin);
    expect(typeResponse.statusCode).toBe(201);
    const roomResponse = await write('/rooms', { buildingId: building.id, floorId: floor.id, roomTypeId: RoomTypeResponseSchema.parse(typeResponse.json()).roomType.id, number: 'A201', kind: 'GUEST', genderPolicyOverride: null, lockCode: null, tags: [], position: null }, admin);
    expect(roomResponse.statusCode).toBe(201);
    const roomId = RoomResponseSchema.parse(roomResponse.json()).room.id;
    async function roomView() {
      const response = await app.app.inject({ url: `/api/rooms/${roomId}?date=${today}`, headers: { cookie: front.cookie } });
      expect(response.statusCode).toBe(200); return RoomResponseSchema.parse(response.json()).room;
    }
    async function createAllocated(from: string, to: string, name: string) {
      const draftId = randomUUID();
      const draftResponse = await app.app.inject({ method: 'PUT', url: `/api/reservation-drafts/${draftId}`, headers: { origin, cookie: front.cookie, 'x-csrf-token': front.csrf, 'idempotency-key': randomUUID() }, payload: {
        expectedVersion: 0, payload: { source: 'FRONT_DESK', mode: 'PERSON', during: { from, to }, contact: null, referrer: null, remarks: '', members: [{ id: randomUUID(), personId: null, name, gender: 'MALE', phone: null, document: { action: 'CLEAR' } }] },
      } });
      expect(draftResponse.statusCode).toBe(200);
      const draft = DraftResponseSchema.parse(draftResponse.json()).draft;
      const created = await write('/reservations', { draftId, draftVersion: draft.version });
      expect(created.statusCode).toBe(201);
      const order = ReservationResponseSchema.parse(created.json()).reservation;
      const allocated = await write(`/reservations/${order.id}/allocation/commit`, { expectedVersion: order.version, placements: [{ clientId: randomUUID(), mode: 'PERSON', roomId, roomVersion: (await roomView()).version, during: { from, to }, allocationMode: 'EXCLUSIVE', memberIds: order.members.map(member => member.id) }] });
      expect(allocated.statusCode).toBe(200);
      const saved = ReservationResponseSchema.parse(allocated.json()).reservation;
      expect(saved.stays).toHaveLength(1); expect(saved.stays[0]?.roomId).toBe(roomId); expect(saved.unassignedMemberIds).toEqual([]);
      return saved;
    }
    const current = await createAllocated(today, day(2), '合成今日在住者');
    const entered = await write(`/reservations/${current.id}/stays/check-in`, { expectedVersion: current.version, selections: [{ scope: 'ROOM', stayId: current.stays[0]!.id, expectedStayVersion: current.stays[0]!.version }], occurrence: { kind: 'NOW' } });
    expect(entered.statusCode).toBe(200);
    const currentStay = StayOperationResponseSchema.parse(entered.json()).reservation.stays[0]!;
    expect(currentStay.status).toBe('IN_HOUSE'); expect(currentStay.actualCheckInAt).not.toBeNull();
    const future = await createAllocated(day(7), day(9), '合成未来访客');
    expect(future.id).not.toBe(current.id);
    async function currentFacts() {
      const db = app.runtime.db;
      return {
        reservation: await db.selectFrom('reservation').selectAll().where('id', '=', current.id).executeTakeFirstOrThrow(),
        members: await db.selectFrom('reservation_member').selectAll().where('reservation_id', '=', current.id).orderBy('id').execute(),
        stays: await db.selectFrom('room_stay').selectAll().where('reservation_id', '=', current.id).orderBy('id').execute(),
        occupants: await db.selectFrom('room_stay_occupant').selectAll().where('reservation_id', '=', current.id).orderBy('id').execute(),
        beds: await db.selectFrom('bed_hold').selectAll().where('room_stay_id', '=', currentStay.id).orderBy('id').execute(),
        people: await db.selectFrom('person_hold').selectAll().where('occupant_id', 'in', db.selectFrom('room_stay_occupant').select('id').where('reservation_id', '=', current.id)).orderBy('id').execute(),
        cards: await db.selectFrom('key_card').selectAll().where('room_stay_id', '=', currentStay.id).orderBy('id').execute(),
        events: await db.selectFrom('reservation_event').selectAll().where('reservation_id', '=', current.id).orderBy('id').execute(),
        cleaning: await db.selectFrom('task').selectAll().where('room_id', '=', roomId).orderBy('id').execute(),
      };
    }
    const before = await currentFacts(), beforeState = (await roomView()).state;
    expect(beforeState).toMatchObject({ baseState: 'IN_HOUSE', people: 1, occupiedBeds: 1, heldBeds: 1 });
    expect(before.occupants).toHaveLength(1); expect(before.beds).toHaveLength(1); expect(before.people).toHaveLength(1);
    expect(before.occupants[0]).toMatchObject({ active: true, actual_check_out_at: null });
    expect(before.occupants[0]?.actual_check_in_at).not.toBeNull();
    expect(before.beds[0]?.active).toBe(true); expect(before.people[0]?.active).toBe(true);
    expect(await app.runtime.db.selectFrom('bed_hold').select('id').where('room_stay_id', '=', future.stays[0]!.id).where('active', '=', true).execute()).toHaveLength(1);
    const cancelledResponse = await write(`/reservations/${future.id}/cancel`, { expectedVersion: future.version, reason: '合成取消下周预订' });
    expect(cancelledResponse.statusCode).toBe(200);
    const cancelled = ReservationResponseSchema.parse(cancelledResponse.json()).reservation;
    expect(cancelled.status).toBe('CANCELLED'); expect(cancelled.stays[0]?.status).toBe('CANCELLED');
    expect(await currentFacts()).toEqual(before); expect((await roomView()).state).toEqual(beforeState);
    expect(await app.runtime.db.selectFrom('bed_hold').select('id').where('room_stay_id', '=', future.stays[0]!.id).where('active', '=', true).execute()).toEqual([]);
    expect(await app.runtime.db.selectFrom('person_hold').select('id').where('occupant_id', 'in', app.runtime.db.selectFrom('room_stay_occupant').select('id').where('reservation_id', '=', future.id)).where('active', '=', true).execute()).toEqual([]);
    const replacement = await createAllocated(day(7), day(9), '合成重新预约访客');
    expect(replacement.id).not.toBe(future.id); expect(replacement.stays[0]?.heldBedIds).toEqual(currentStay.heldBedIds);
    expect(await currentFacts()).toEqual(before); expect((await roomView()).state).toEqual(beforeState);
  });
  it('RES-04 RES-05 INV-G same-key cancellation stores one event/audit/outbox and its receipt, then restores through HTTP',async()=>{
    const f=await fixture('PERSON',['RESERVED']);const key=randomUUID();const body={expectedVersion:1,reason:'合成网页取消'};
    const results=await Promise.all([write(`/reservations/${f.id}/cancel`,body,front,key),write(`/reservations/${f.id}/cancel`,body,front,key)]);
    expect(results.map(r=>r.statusCode)).toEqual([200,200]);expect(results[0]!.json()).toEqual(results[1]!.json());
    const cancelled=ReservationResponseSchema.parse(results[0]!.json()).reservation;
    expect(cancelled.status).toBe('CANCELLED');
    const receipt=await app.app.inject({url:`/api/reservation-operations/${key}`,headers:{cookie:front.cookie}});
    expect(receipt.json()).toMatchObject({state:'COMPLETED',status:200,body:results[0]!.json()});
    expect(await handle.db.selectFrom('reservation_event').select('id').where('reservation_id','=',f.id).where('type','=','CANCELLED').execute()).toHaveLength(1);
    expect(await handle.db.selectFrom('audit_event').select('id').where('entity_id','=',f.id).where('action','=','reservation.cancelled').execute()).toHaveLength(1);
    expect((await sql<{amount:string}>`select count(*) amount from outbox where topic='reservation.cancelled' and payload->>'entityId'=${f.id}`.execute(handle.db)).rows[0]?.amount).toBe('1');
    const restored=await write(`/reservations/${f.id}/restore`,{expectedVersion:cancelled.version,cancellationEventId:cancelled.lastCancellationEventId});
    expect(restored.statusCode,restored.body).toBe(200);expect(ReservationResponseSchema.parse(restored.json()).reservation.status).toBe('ACTIVE');
  });
  it('IDC-03 IAM-05 front desk cannot clear an EXACT blacklist match while ADMIN clears only the selected member',async()=>{
    const f=await fixture('PERSON',['RESERVED','RESERVED']);const member=f.rows[0]!;
    const hit=randomUUID();await handle.db.updateTable('reservation_member').set({phone_snapshot:'0000000000'}).where('id','=',member.member).execute();
    await handle.db.insertInto('blacklist_entry').values({id:hit,name:member.name,phone:'0000000000',reason:'合成权限核验'}).execute();
    const path=`/reservations/${f.id}/members/${member.member}/blacklist-clearance`;const body={expectedVersion:1,expectedPersonVersion:1,expectedMatches:[{id:hit,version:1,kind:'EXACT'}],reason:'合成核对通过'};
    expect((await write(path,body)).statusCode).toBe(403);
    const result=await write(path,body,admin);expect(result.statusCode,result.body).toBe(200);
    const saved=ReservationResponseSchema.parse(result.json()).reservation;expect(saved.members.find(m=>m.id===member.member)?.blacklistCleared).toBe(true);
    expect(saved.members.find(m=>m.id===f.rows[1]!.member)?.blacklistCleared).toBe(false);
  });

  it('RES-04 RES-05 IDC-04 cancellation reason is protected across release history and stays recoverable by exact event context',async()=>{
    const f=await fixture('PERSON',['RESERVED','RESERVED']),key=randomUUID(),reason='合成核对旅客 ABCD8765 后取消',input={expectedVersion:1,reason};
    const result=await write(`/reservations/${f.id}/cancel`,input,front,key);expect(result.statusCode,result.body).toBe(200);const cancelled=ReservationResponseSchema.parse(result.json()).reservation;
    const event=await handle.db.selectFrom('reservation_event').selectAll().where('id','=',cancelled.lastCancellationEventId!).executeTakeFirstOrThrow();expect(JSON.stringify(event)).not.toContain('ABCD8765');
    const parseReason=(value:unknown)=>z.object({reasonEventId:z.uuid(),reasonProtected:z.strictObject({algorithm:z.literal('AES-256-GCM'),keyVersion:z.string(),nonce:z.string(),ciphertext:z.string(),tag:z.string()})}).parse(value),details=parseReason(event.details),context={eventId:event.id,actorId:'00000000-0000-4000-8000-000000000002'};
    expect(details.reasonEventId).toBe(event.id);expect(app.runtime.personalData!.auditReasons.decrypt(details.reasonProtected,context)).toEqual({reason});expect(()=>app.runtime.personalData!.auditReasons.decrypt(details.reasonProtected,{...context,actorId:actor})).toThrow();expect(()=>app.runtime.personalData!.auditReasons.decrypt(details.reasonProtected,{...context,eventId:randomUUID()})).toThrow();
    const audit=await handle.db.selectFrom('audit_event').selectAll().where('entity_id','=',f.id).where('action','=','reservation.cancelled').executeTakeFirstOrThrow();expect(parseReason(audit.before_after)).toEqual(details);
    const stays=await handle.db.selectFrom('room_stay').selectAll().where('reservation_id','=',f.id).execute(),occupants=await handle.db.selectFrom('room_stay_occupant').selectAll().where('reservation_id','=',f.id).execute(),history=await handle.db.selectFrom('stay_event').selectAll().where('reservation_event_id','=',event.id).execute();expect(stays).toHaveLength(2);expect(occupants).toHaveLength(2);expect(history.length).toBeGreaterThan(0);
    const receipt=await app.app.inject({url:`/api/reservation-operations/${key}`,headers:{cookie:front.cookie}});expect(receipt.statusCode).toBe(200);expect(receipt.body).not.toContain('reasonProtected');
    for(const record of [event,audit,stays,occupants,history,result.json(),receipt.json()])expect(JSON.stringify(record)).not.toContain('ABCD8765');
    expect(stays.every(s=>s.release_reason==='取消理由已加密，见本次取消事件')).toBe(true);expect(occupants.every(o=>o.release_reason==='取消理由已加密，见本次取消事件')).toBe(true);
    expect((await write(`/reservations/${f.id}/cancel`,input,front,key)).json()).toEqual(result.json());expect(await handle.db.selectFrom('reservation_event').select('id').where('reservation_id','=',f.id).where('type','=','CANCELLED').execute()).toHaveLength(1);
    const restored=await write(`/reservations/${f.id}/restore`,{expectedVersion:cancelled.version,cancellationEventId:cancelled.lastCancellationEventId});expect(restored.statusCode,restored.body).toBe(200);expect(ReservationResponseSchema.parse(restored.json()).reservation.stays.map(s=>s.status)).toEqual(['RESERVED','RESERVED']);
  });
});
