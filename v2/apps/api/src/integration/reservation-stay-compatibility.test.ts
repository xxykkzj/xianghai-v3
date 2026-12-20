import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { withStayReasonContext } from '../stay-reasons.js';
import { personalDataServices } from '../personal-data.js';
import { createDesk, pairDevice, heartbeatDevice } from '../device-control.js';
import { createDeviceCommand, applyDeviceCommandResult } from '../device-command-business.js';
import { claimCommandOnce, recordDeviceCommandResult } from '../device-command-broker.js';
import { digest } from '../security.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { sql } from 'kysely';
import { createDatabase } from '@hms/db';
import { DeskResponseSchema, ReservationResponseSchema, type AllocationPlacement } from '@hms/contracts';
import { cancelReservation, restoreReservation } from '../reservation-lifecycle.js';
import { allocationPreview, allocationRecommendation, commitAllocation } from '../reservation-allocation.js';
import { extendStay, moveStay } from '../stay-amendments.js';
import { checkInStays, checkOutStays } from '../stay-operations.js';
import type { ReservationChange, ReservationTransaction } from '../reservation-common.js';
const personalData=personalDataServices(integrationPersonalDataConfig());
const handle=createDatabase(inject('databaseUrl')); afterAll(()=>handle.destroy());
const actor='00000000-0000-4000-8000-000000000001'; const during='[2099-06-01,2099-06-03)';
async function command(body:(db:ReservationTransaction)=>Promise<ReservationChange>){return handle.db.transaction().execute(async db=>{const result=await withStayReasonContext(db,actor,personalData,{},()=>body(db));await sql`set constraints all immediate`.execute(db);return ReservationResponseSchema.parse({reservation:(result.body as {reservation:unknown}).reservation}).reservation;});}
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

async function extraPerson(f: Awaited<ReturnType<typeof fixture>>, state: 'PENDING'|'CHECKED_OUT'='PENDING') {
 const row=f.rows[0]!,person=randomUUID(),member=randomUUID(),occupant=randomUUID();
 await handle.db.transaction().execute(async db=>{
  await db.insertInto('person').values({id:person,name:'合成第二人',gender:'MALE'}).execute();
  await db.insertInto('reservation_member').values({id:member,reservation_id:f.id,person_id:person,name_snapshot:'合成第二人',gender_snapshot:'MALE',during}).execute();
  await db.insertInto('room_stay_occupant').values({id:occupant,room_stay_id:row.stay,reservation_id:f.id,member_id:member,person_id:person,room_id:row.room,bed_id:row.beds[1]!,during,active:state==='PENDING',actual_check_in_at:state==='CHECKED_OUT'?new Date('2099-06-01T02:00:00Z'):null,actual_check_out_at:state==='CHECKED_OUT'?new Date('2099-06-01T03:00:00Z'):null,release_kind:state==='CHECKED_OUT'?'CHECKED_OUT':null}).execute();
  if(state==='PENDING'){
   await db.insertInto('bed_hold').values({id:randomUUID(),room_stay_id:row.stay,room_id:row.room,bed_id:row.beds[1]!,occupant_id:occupant,during,active:true}).execute();
   await db.insertInto('person_hold').values({id:randomUUID(),occupant_id:occupant,person_id:person,during,active:true}).execute();
  }else await db.updateTable('room_stay').set({actual_check_in_at:new Date('2099-06-01T02:00:00Z'),actual_check_out_at:new Date('2099-06-01T03:00:00Z')}).where('id','=',row.stay).execute();
 });return {person,member,occupant};
}
const placement=(row:Awaited<ReturnType<typeof fixture>>['rows'][number],exclusive=false):AllocationPlacement=>({clientId:randomUUID(),stayId:row.stay,mode:'PERSON',roomId:row.room,roomVersion:1,during:{from:'2099-06-01',to:'2099-06-03'},allocationMode:exclusive?'EXCLUSIVE':'SHARED',memberIds:[row.member]});
describe('stay lifecycle compatibility with legacy allocation and cancellation',()=>{
 it('RES-03 ALLOC-05 A1 unchanged reserved stay keeps its issued card and exact occupant identities',async()=>{
  const f=await fixture('PERSON',['RESERVED','RESERVED']);const first=f.rows[0]!,second=f.rows[1]!;const card=await putCard(first.stay,first.room);
  const before=await handle.db.selectFrom('bed_hold').select('id').where('room_stay_id','=',first.stay).execute();
  const result=await command(db=>commitAllocation(db,f.id,1,[placement(first),placement(second,true)],actor));
  expect(result.stays.find(s=>s.id===first.stay)?.status).toBe('RESERVED');
  expect(await handle.db.selectFrom('room_stay_occupant').select(['id','active']).where('room_stay_id','=',first.stay).execute()).toEqual([{id:first.occupant,active:true}]);
  expect(await handle.db.selectFrom('bed_hold').select('id').where('room_stay_id','=',first.stay).execute()).toEqual(before);
  expect(await handle.db.selectFrom('key_card').select(['room_stay_id','state']).where('id','=',card.id).executeTakeFirst()).toEqual({room_stay_id:first.stay,state:'ISSUED'});
 });
 it('RES-03 ALLOC-05 A1 preserving one row never bypasses the omitted own reserved card guard',async()=>{
  const f=await fixture('PERSON',['RESERVED','RESERVED']);await putCard(f.rows[1]!.stay,f.rows[1]!.room);
  await expect(command(db=>commitAllocation(db,f.id,1,[placement(f.rows[0]!)],actor))).rejects.toMatchObject({code:'CARD_RETURN_REQUIRED'});
 });
 it('RES-04 STAY-01 cancels only the pending person under an IN_HOUSE parent then restores that exact child',async()=>{
  const f=await fixture('PERSON',['IN_HOUSE']),old=f.rows[0]!,pending=await extraPerson(f);
  const cancelled=await command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:1,reason:'合成部分到离取消'}));
  expect(cancelled.status).toBe('PARTIALLY_CANCELLED');
  expect(await handle.db.selectFrom('room_stay_occupant').select(['active','release_kind']).where('id','=',pending.occupant).executeTakeFirst()).toEqual({active:false,release_kind:'CANCELLED'});
  expect(await handle.db.selectFrom('room_stay_occupant').select('active').where('id','=',old.occupant).executeTakeFirst()).toEqual({active:true});
  const restored=await command(db=>restoreReservation(db,f.id,actor,{expectedVersion:cancelled.version,cancellationEventId:cancelled.lastCancellationEventId!}));
  expect(restored.status).toBe('ACTIVE');expect(restored.stays.find(s=>s.id===old.stay)?.status).toBe('IN_HOUSE');
  expect(await handle.db.selectFrom('room_stay_occupant').select(['active','release_kind','bed_id']).where('id','=',pending.occupant).executeTakeFirst()).toEqual({active:true,release_kind:null,bed_id:old.beds[1]});
 });
 it('RES-04 RES-05 STAY-02 cancelling a RESERVED parent preserves checked-out person history and restores only pending',async()=>{
  const f=await fixture('PERSON',['RESERVED']),pending=f.rows[0]!,departed=await extraPerson(f,'CHECKED_OUT');
  const before=await handle.db.selectFrom('room_stay_occupant').selectAll().where('id','=',departed.occupant).executeTakeFirstOrThrow();
  const cancelled=await command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:1,reason:'合成取消余项'}));
  expect(await handle.db.selectFrom('room_stay_occupant').selectAll().where('id','=',departed.occupant).executeTakeFirst()).toEqual(before);
  expect(cancelled.stays.find(s=>s.id===pending.stay)?.status).toBe('CHECKED_OUT');
  const restored=await command(db=>restoreReservation(db,f.id,actor,{expectedVersion:cancelled.version,cancellationEventId:cancelled.lastCancellationEventId!}));
  expect(restored.stays.find(s=>s.id===pending.stay)?.status).toBe('RESERVED');
  expect(await handle.db.selectFrom('room_stay_occupant').selectAll().where('id','=',departed.occupant).executeTakeFirst()).toEqual(before);
 });
 it('RES-03 STAY-02 changing pending allocation never overwrites a former roommate history row',async()=>{
  const f=await fixture('PERSON',['RESERVED']),pending=f.rows[0]!,departed=await extraPerson(f,'CHECKED_OUT');
  const before=await handle.db.selectFrom('room_stay_occupant').selectAll().where('id','=',departed.occupant).executeTakeFirstOrThrow();
  const result=await command(db=>commitAllocation(db,f.id,1,[placement(pending,true)],actor));
  expect(await handle.db.selectFrom('room_stay_occupant').selectAll().where('id','=',departed.occupant).executeTakeFirst()).toEqual(before);
  expect(result.stays.find(s=>s.id===pending.stay)?.status).toBe('CHECKED_OUT');
  expect(result.stays.filter(s=>s.status==='RESERVED')).toHaveLength(1);
 });
});

it('RES-05 STAY-02 restores pending child after its former actual roommate has also checked out',async()=>{
 const f=await fixture('PERSON',['IN_HOUSE']),row=f.rows[0]!,pending=await extraPerson(f);
 const cancelled=await command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:1,reason:'合成部分取消'}));
 const stayed=cancelled.stays.find(s=>s.id===row.stay)!;
 const checked=await command(db=>checkOutStays(db,f.id,actor,{expectedVersion:cancelled.version,selections:[{scope:'ROOM',stayId:row.stay,expectedStayVersion:stayed.version,capacityDisposition:'RELEASE',returnCardIds:[]}],occurrence:{kind:'NOW'}},new Date('2099-06-01T04:00:00Z')));
 expect(checked.stays.find(s=>s.id===row.stay)?.during).toEqual({from:'2099-06-01',to:'2099-06-01'});
 const restored=await command(db=>restoreReservation(db,f.id,actor,{expectedVersion:checked.version,cancellationEventId:cancelled.lastCancellationEventId!}));
 expect(restored.stays.find(s=>s.id===row.stay)?.during).toEqual({from:'2099-06-01',to:'2099-06-03'});
 expect(await handle.db.selectFrom('room_stay_occupant').select(['active','release_kind']).where('id','=',row.occupant).executeTakeFirst()).toEqual({active:false,release_kind:'CHECKED_OUT'});
 expect(await handle.db.selectFrom('room_stay_occupant').select(['active','bed_id']).where('id','=',pending.occupant).executeTakeFirst()).toEqual({active:true,bed_id:row.beds[1]});
});
it('RES-05 INV-A restoring a mixed parent refuses its original bed even when another bed is free',async()=>{
 const f=await fixture('PERSON',['IN_HOUSE']),row=f.rows[0]!,pending=await extraPerson(f);
 const cancelled=await command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:1,reason:'合成取消'}));
 await handle.db.transaction().execute(async db=>{
  await db.insertInto('bed').values({id:randomUUID(),room_id:row.room,label:'合成空余第三床'}).execute();
  const order=randomUUID(),stay=randomUUID(),member=randomUUID(),person=randomUUID(),occupant=randomUUID();
  await db.insertInto('reservation').values({id:order,reference:order,source:'FRONT_DESK',mode:'PERSON',during}).execute();
  await db.insertInto('person').values({id:person,name:'合成后来客',gender:'MALE'}).execute();
  await db.insertInto('reservation_member').values({id:member,reservation_id:order,person_id:person,name_snapshot:'合成后来客',gender_snapshot:'MALE',during}).execute();
  await db.insertInto('room_stay').values({id:stay,reservation_id:order,room_id:row.room,during,exclusive:false,gender_key:'MALE'}).execute();
  await db.insertInto('room_stay_occupant').values({id:occupant,room_stay_id:stay,reservation_id:order,member_id:member,person_id:person,room_id:row.room,bed_id:row.beds[1]!,during}).execute();
  await db.insertInto('bed_hold').values({id:randomUUID(),room_stay_id:stay,room_id:row.room,bed_id:row.beds[1]!,occupant_id:occupant,during,active:true}).execute();
  await db.insertInto('person_hold').values({id:randomUUID(),occupant_id:occupant,person_id:person,during,active:true}).execute();
 });
 await expect(command(db=>restoreReservation(db,f.id,actor,{expectedVersion:cancelled.version,cancellationEventId:cancelled.lastCancellationEventId!}))).rejects.toMatchObject({code:'ALLOCATION_CONFLICT'});
 expect(await handle.db.selectFrom('room_stay_occupant').select('active').where('id','=',pending.occupant).executeTakeFirst()).toEqual({active:false});
});
it('RES-03 RES-04 STAY-02 retained capacity survives complete-plan omission and explicit cancel restores only capacity',async()=>{
 const f=await fixture('PERSON',['IN_HOUSE']),row=f.rows[0]!;
 await handle.db.transaction().execute(async db=>{
  await db.updateTable('room_stay').set({exclusive:true}).where('id','=',row.stay).execute();
  await db.updateTable('bed_hold').set({occupant_id:null}).where('room_stay_id','=',row.stay).execute();
  await db.insertInto('bed_hold').values({id:randomUUID(),room_stay_id:row.stay,room_id:row.room,bed_id:row.beds[1]!,during,active:true}).execute();
 });
 const kept=await command(db=>checkOutStays(db,f.id,actor,{expectedVersion:1,selections:[{scope:'PEOPLE',stayId:row.stay,expectedStayVersion:1,occupantIds:[row.occupant],capacityDisposition:'KEEP',returnCardIds:[]}],occurrence:{kind:'NOW'}},new Date('2099-06-01T04:00:00Z')));
 const unchanged=await command(db=>commitAllocation(db,f.id,kept.version,[],actor));expect(unchanged.stays.find(s=>s.id===row.stay)?.capacityRetained).toBe(true);
 const cancelled=await command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:unchanged.version,reason:'合成取消保留容量'}));
 expect(cancelled.stays.find(s=>s.id===row.stay)?.status).toBe('CHECKED_OUT');
 const restored=await command(db=>restoreReservation(db,f.id,actor,{expectedVersion:cancelled.version,cancellationEventId:cancelled.lastCancellationEventId!}));
 expect(restored.stays.find(s=>s.id===row.stay)?.capacityRetained).toBe(true);
 expect(await handle.db.selectFrom('room_stay_occupant').select('id').where('room_stay_id','=',row.stay).where('active','=',true).execute()).toHaveLength(0);
 expect(await handle.db.selectFrom('bed_hold').select('id').where('room_stay_id','=',row.stay).where('active','=',true).execute()).toHaveLength(2);
});
it('RES-05 reads an exact legacy cancellation batch whose new occupant release column is null',async()=>{
 const f=await fixture('PERSON',['RESERVED']),row=f.rows[0]!;const cancelled=await command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:1,reason:'合成M2批次'}));
 await handle.db.updateTable('room_stay_occupant').set({release_kind:null,release_reason:null}).where('id','=',row.occupant).execute();
 const restored=await command(db=>restoreReservation(db,f.id,actor,{expectedVersion:cancelled.version,cancellationEventId:cancelled.lastCancellationEventId!}));
 expect(restored.stays.find(s=>s.id===row.stay)?.status).toBe('RESERVED');
 expect(await handle.db.selectFrom('room_stay_occupant').select('active').where('id','=',row.occupant).executeTakeFirst()).toEqual({active:true});
});
it('RES-05 STAY-05 a batch member explicitly marked unused later is not revived',async()=>{
 const f=await fixture('PERSON',['IN_HOUSE']),pending=await extraPerson(f);const cancelled=await command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:1,reason:'合成取消'}));
 await handle.db.updateTable('room_stay_occupant').set({release_kind:'UNUSED',release_reason:'合成事后明确未使用'}).where('id','=',pending.occupant).execute();
 await command(db=>restoreReservation(db,f.id,actor,{expectedVersion:cancelled.version,cancellationEventId:cancelled.lastCancellationEventId!}));
 expect(await handle.db.selectFrom('room_stay_occupant').select(['active','release_kind']).where('id','=',pending.occupant).executeTakeFirst()).toEqual({active:false,release_kind:'UNUSED'});
});


it('STAY-02 ALLOC-05 completed people leave preview defaults but an expanded plan becomes unassigned again',async()=>{
 const f=await fixture('PERSON',['RESERVED']),departed=await extraPerson(f,'CHECKED_OUT');
 const rows=[placement(f.rows[0]!)];
 const preview=await allocationPreview(handle.db,f.id,rows);expect(preview.allowed).toBe(true);expect(preview.unassignedMemberIds).toEqual([]);
 const recommended=await allocationRecommendation(handle.db,f.id,{expectedVersion:1,memberIds:[departed.member],during:{from:'2099-06-01',to:'2099-06-03'},strategy:'EACH_PERSON',preferredRoomTypeId:null,preferredTags:[]});
 expect(recommended.allowed).toBe(true);expect(recommended.placements).toEqual([]);
 await handle.db.transaction().execute(async db=>{
  await db.updateTable('reservation').set({during:'[2099-06-01,2099-06-04)'}).where('id','=',f.id).execute();
  await db.updateTable('reservation_member').set({during:'[2099-06-01,2099-06-04)'}).where('id','=',departed.member).execute();
 });
 expect((await allocationPreview(handle.db,f.id,rows)).unassignedMemberIds).toEqual([departed.member]);
 const expanded=await allocationRecommendation(handle.db,f.id,{expectedVersion:1,memberIds:[departed.member],during:{from:'2099-06-03',to:'2099-06-04'},strategy:'EACH_PERSON',preferredRoomTypeId:null,preferredTags:[]});
 expect(expanded.allowed).toBe(true);expect(expanded.placements.flatMap(p=>p.bedAssignments.map(a=>a.memberId))).toEqual([departed.member]);
});


it('STAY-03 STAY-02 ALLOC-05 an in-stay extension followed by zero-night checkout completes its final planned period',async()=>{
 const f=await fixture('PERSON',['IN_HOUSE']),row=f.rows[0]!;
 const extended=await command(db=>extendStay(db,f.id,row.stay,actor,{expectedVersion:1,expectedStayVersion:1,newTo:'2099-06-05',reason:'合成续住后实际早离',occurrence:{kind:'NOW'}},new Date('2099-06-01T03:00:00Z')));
 const out=await command(db=>checkOutStays(db,f.id,actor,{expectedVersion:extended.version,selections:[{scope:'ROOM',stayId:row.stay,expectedStayVersion:extended.stays.find(s=>s.id===row.stay)!.version,capacityDisposition:'RELEASE',returnCardIds:[]}],occurrence:{kind:'NOW'}},new Date('2099-06-01T04:00:00Z')));
 expect(out.stays.find(s=>s.id===row.stay)?.during).toEqual({from:'2099-06-01',to:'2099-06-01'});
 expect(out.stays.find(s=>s.id===row.stay)?.originalDuring).toEqual({from:'2099-06-01',to:'2099-06-03'});
 expect((await allocationPreview(handle.db,f.id,[])).unassignedMemberIds).toEqual([]);
 await handle.db.transaction().execute(async db=>{
  await db.updateTable('reservation').set({during:'[2099-06-01,2099-06-06)'}).where('id','=',f.id).execute();
  await db.updateTable('reservation_member').set({during:'[2099-06-01,2099-06-06)'}).where('id','=',row.member).execute();
 });
 expect((await allocationPreview(handle.db,f.id,[])).unassignedMemberIds).toEqual([row.member]);
});


it('STAY-04 STAY-09 ALLOC-05 same-day A to B to C history finishes once and does not reappear as unassigned',async()=>{
 const f=await fixture('PERSON',['IN_HOUSE']),row=f.rows[0]!;
 const targets=await handle.db.transaction().execute(async db=>{
  const original=await db.selectFrom('room').selectAll().where('id','=',row.room).executeTakeFirstOrThrow();const ids=[randomUUID(),randomUUID()];
  for(const id of ids){await db.insertInto('room').values({id,building_id:original.building_id,floor_id:original.floor_id,room_type_id:original.room_type_id,number:id,kind:'GUEST'}).execute();await db.insertInto('bed').values({id:randomUUID(),room_id:id,label:'合成换房床'}).execute();}return ids;
 });
 let state=await command(db=>moveStay(db,f.id,row.stay,actor,{expectedVersion:1,expectedStayVersion:1,scope:'ROOM',targetStayId:randomUUID(),targetRoomId:targets[0]!,targetRoomVersion:1,allocationMode:'SHARED',reason:'合成第一次换房',occurrence:{kind:'NOW'},targetManualCards:[]},new Date('2099-06-02T02:00:00Z')));
 const middle=state.stays.find(s=>s.roomId===targets[0])!;
 state=await command(db=>moveStay(db,f.id,middle.id,actor,{expectedVersion:state.version,expectedStayVersion:middle.version,scope:'ROOM',targetStayId:randomUUID(),targetRoomId:targets[1]!,targetRoomVersion:1,allocationMode:'SHARED',reason:'合成第二次换房',occurrence:{kind:'NOW'},targetManualCards:[]},new Date('2099-06-02T03:00:00Z')));
 const terminal=state.stays.find(s=>s.roomId===targets[1])!;
 const out=await command(db=>checkOutStays(db,f.id,actor,{expectedVersion:state.version,selections:[{scope:'ROOM',stayId:terminal.id,expectedStayVersion:terminal.version,capacityDisposition:'RELEASE',returnCardIds:[]}],occurrence:{kind:'NOW'}},new Date('2099-06-02T04:00:00Z')));
 expect(out.stays.filter(s=>s.status==='MOVED')).toHaveLength(2);expect(out.stays.find(s=>s.id===terminal.id)?.originalDuring).toEqual({from:'2099-06-02',to:'2099-06-03'});
 expect((await allocationPreview(handle.db,f.id,[])).unassignedMemberIds).toEqual([]);
});


it.each([false,true])('RES-05 STAY-03 restoring a pending roommate preserves original dates after the actual roommate extends (exclusive=%s)',async(exclusive)=>{
 const f=await fixture('PERSON',['IN_HOUSE']),row=f.rows[0]!,pending=await extraPerson(f);
 if(exclusive)await handle.db.transaction().execute(async db=>{await db.updateTable('room_stay').set({exclusive:true}).where('id','=',row.stay).execute();await db.updateTable('bed_hold').set({occupant_id:null}).where('room_stay_id','=',row.stay).execute();});
 const cancelled=await command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:1,reason:'合成先取消未到室友'}));
 const extended=await command(db=>extendStay(db,f.id,row.stay,actor,{expectedVersion:cancelled.version,expectedStayVersion:cancelled.stays.find(s=>s.id===row.stay)!.version,newTo:'2099-06-06',reason:'合成只给已到者续住',occurrence:{kind:'NOW'}},new Date('2099-06-01T04:00:00Z')));
 const restored=await command(db=>restoreReservation(db,f.id,actor,{expectedVersion:extended.version,cancellationEventId:cancelled.lastCancellationEventId!}));
 expect(restored.stays.find(s=>s.id===row.stay)?.during).toEqual({from:'2099-06-01',to:'2099-06-06'});
 const periods=await handle.db.selectFrom('room_stay_occupant').select(['id','during','active']).where('room_stay_id','=',row.stay).execute();
 expect(periods.find(o=>o.id===row.occupant)).toMatchObject({active:true,during:'[2099-06-01,2099-06-06)'});
 expect(periods.find(o=>o.id===pending.occupant)).toMatchObject({active:true,during:'[2099-06-01,2099-06-03)'});
 expect(await handle.db.selectFrom('person_hold').select('during').where('occupant_id','=',pending.occupant).where('active','=',true).execute()).toEqual([{during:'[2099-06-01,2099-06-03)'}]);
 if(exclusive)expect(await handle.db.selectFrom('bed_hold').select('during').where('room_stay_id','=',row.stay).where('active','=',true).execute()).toEqual([{during:'[2099-06-01,2099-06-06)'},{during:'[2099-06-01,2099-06-06)'}]);
 else expect(await handle.db.selectFrom('bed_hold').select('during').where('occupant_id','=',pending.occupant).where('active','=',true).execute()).toEqual([{during:'[2099-06-01,2099-06-03)'}]);
});


it.each(['PEOPLE','ROOM'] as const)('STAY-04 RES-05 moving restored shorter roommate preserves each selected plan (scope=%s)',async(scope)=>{
 const f=await fixture('PERSON',['IN_HOUSE']),row=f.rows[0]!,shorter=await extraPerson(f);
 const cancelled=await command(db=>cancelReservation(db,{personalData},f.id,actor,{expectedVersion:1,reason:'合成换房前取消未到者'}));
 const extended=await command(db=>extendStay(db,f.id,row.stay,actor,{expectedVersion:cancelled.version,expectedStayVersion:cancelled.stays.find(s=>s.id===row.stay)!.version,newTo:'2099-06-06',reason:'合成已到者独立续住',occurrence:{kind:'NOW'}},new Date('2099-06-01T04:00:00Z')));
 const restored=await command(db=>restoreReservation(db,f.id,actor,{expectedVersion:extended.version,cancellationEventId:cancelled.lastCancellationEventId!}));
 const checked=await command(db=>checkInStays(db,f.id,actor,{expectedVersion:restored.version,selections:[{scope:'PEOPLE',stayId:row.stay,expectedStayVersion:restored.stays.find(s=>s.id===row.stay)!.version,occupantIds:[shorter.occupant]}],occurrence:{kind:'NOW'}},new Date('2099-06-01T05:00:00Z')));
 const targetRoomId=await handle.db.transaction().execute(async db=>{
  const original=await db.selectFrom('room').selectAll().where('id','=',row.room).executeTakeFirstOrThrow(),id=randomUUID();
  await db.insertInto('room').values({id,building_id:original.building_id,floor_id:original.floor_id,room_type_id:original.room_type_id,number:id,kind:'GUEST'}).execute();
  await db.insertInto('bed').values([0,1].map(i=>({id:randomUUID(),room_id:id,label:`合成换房床${i}`}))).execute();return id;
 });
 const targetStayId=randomUUID();
 const input={expectedVersion:checked.version,expectedStayVersion:checked.stays.find(s=>s.id===row.stay)!.version,targetStayId,targetRoomId,targetRoomVersion:1,allocationMode:'SHARED' as const,reason:'合成保留个人计划的换房',occurrence:{kind:'NOW' as const},targetManualCards:[],...(scope==='PEOPLE'?{scope:'PEOPLE' as const,occupantIds:[shorter.occupant]}:{scope:'ROOM' as const})};
 const moved=await command(db=>moveStay(db,f.id,row.stay,actor,input,new Date('2099-06-01T06:00:00Z')));
 const destination=moved.stays.find(s=>s.id===targetStayId)!;
 expect(destination.during).toEqual({from:'2099-06-01',to:scope==='PEOPLE'?'2099-06-03':'2099-06-06'});
 expect(destination.occupants?.find(o=>o.memberId===shorter.member)?.during).toEqual({from:'2099-06-01',to:'2099-06-03'});
 if(scope==='ROOM')expect(destination.occupants?.find(o=>o.memberId===row.member)?.during).toEqual({from:'2099-06-01',to:'2099-06-06'});
 else expect(moved.stays.find(s=>s.id===row.stay)?.occupants?.find(o=>o.memberId===row.member)).toMatchObject({active:true,during:{from:'2099-06-01',to:'2099-06-06'}});
 const newShorter=destination.occupants!.find(o=>o.memberId===shorter.member)!;
 expect(await handle.db.selectFrom('person_hold').select('during').where('occupant_id','=',newShorter.id).where('active','=',true).execute()).toEqual([{during:'[2099-06-01,2099-06-03)'}]);
 expect(await handle.db.selectFrom('bed_hold').select('during').where('occupant_id','=',newShorter.id).where('active','=',true).execute()).toEqual([{during:'[2099-06-01,2099-06-03)'}]);
});


async function withActualDeviceCards(f:Awaited<ReturnType<typeof fixture>>,rows:typeof f.rows,perform:(commandIds:string[])=>Promise<void>){
 const expiry=(await handle.db.selectFrom('stay_settings').select('card_expiry_local_time').executeTakeFirstOrThrow()).card_expiry_local_time;
 try{
  await handle.db.updateTable('stay_settings').set({card_expiry_local_time:'12:00:00'}).execute();
  const building=(await handle.db.selectFrom('room').select('building_id').where('id','=',f.rows[0]!.room).executeTakeFirstOrThrow()).building_id;
  await handle.db.transaction().execute(async db=>{for(const row of f.rows)await db.updateTable('room').set({lock_code:row.room}).where('id','=',row.room).execute();await db.updateTable('building').set({key_mode:'DEVICE'}).where('id','=',building).execute();});
  const desk=DeskResponseSchema.parse((await handle.db.transaction().execute(db=>createDesk(db,actor,{name:syntheticLabel(),buildingIds:[building],staffIds:[actor]}))).body).desk;
  const code=randomBytes(32).toString('base64url'),secret=randomBytes(32).toString('base64url');await handle.db.insertInto('device_pairing').values({id:randomUUID(),desk_id:desk.id,created_by:actor,code_digest:digest(`device-pairing:v1:${code}`),created_at:sql<Date>`statement_timestamp()`,expires_at:sql<Date>`statement_timestamp()+interval '10 minutes'`}).execute();
  const {device}=await handle.db.transaction().execute(db=>pairDevice(db,{pairingCode:code,clientSecret:secret,programVersion:'0.8.0'},randomUUID())),authorization=`Device ${device.id}.${secret}`;await handle.db.transaction().execute(db=>heartbeatDevice(db,authorization,randomUUID(),{programVersion:'0.8.0',adapterState:'READY',executingCommandId:null}));
  const ids:string[]=[];
  for(const row of rows){const current=await handle.db.selectFrom('room_stay').select('version').where('id','=',row.stay).executeTakeFirstOrThrow();const issued=await handle.db.transaction().execute(async db=>{await db.selectFrom('staff').select('id').where('id','=',actor).forUpdate().execute();return createDeviceCommand(db,actor,{kind:'ISSUE',deskId:desk.id,roomStayId:row.stay,expectedStayVersion:current.version,amount:1},randomUUID());});const payload=issued.command.payload;if(payload.kind!=='ISSUE')throw new Error('synthetic ISSUE required');expect((await claimCommandOnce(handle.db,authorization,randomUUID(),true)).command?.id).toBe(issued.command.id);await recordDeviceCommandResult(handle.db,authorization,issued.command.id,randomUUID(),{kind:'ISSUE',outcome:'SUCCESS',errorCode:null,cards:[{chipSerial:randomUUID(),validFrom:payload.validFrom,validUntil:payload.validUntil}]});await applyDeviceCommandResult(handle.db,issued.command.id);ids.push(issued.command.id);const card=await handle.db.selectFrom('key_card').select(['source','room_stay_id','room_id','id']).where('room_stay_id','=',row.stay).executeTakeFirstOrThrow();expect(card).toMatchObject({source:'DEVICE',room_stay_id:row.stay,room_id:row.room});expect((await handle.db.selectFrom('device_command_card').select('key_card_id').where('command_id','=',issued.command.id).executeTakeFirstOrThrow()).key_card_id).toBe(card.id);}
  await perform(ids);
 }finally{await handle.db.updateTable('stay_settings').set({card_expiry_local_time:expiry}).execute();}
}
async function deviceRowSnapshot(stayId:string,commandId:string){
 return {stay:await handle.db.selectFrom('room_stay').selectAll().where('id','=',stayId).executeTakeFirstOrThrow(),occupants:await handle.db.selectFrom('room_stay_occupant').selectAll().where('room_stay_id','=',stayId).orderBy('id').execute(),beds:await handle.db.selectFrom('bed_hold').selectAll().where('room_stay_id','=',stayId).orderBy('id').execute(),personHolds:await handle.db.selectFrom('person_hold').selectAll().where('occupant_id','in',handle.db.selectFrom('room_stay_occupant').select('id').where('room_stay_id','=',stayId)).orderBy('id').execute(),cards:await handle.db.selectFrom('key_card').selectAll().where('room_stay_id','=',stayId).orderBy('id').execute(),command:await handle.db.selectFrom('device_command').selectAll().where('id','=',commandId).executeTakeFirstOrThrow(),physical:await handle.db.selectFrom('device_command_card').selectAll().where('command_id','=',commandId).orderBy('ordinal').execute(),result:await handle.db.selectFrom('device_command_result').selectAll().where('command_id','=',commandId).executeTakeFirstOrThrow()};
}
describe('KEY-02 RES-03 ALLOC-05 A1 real DEVICE compatibility with legacy allocations',()=>{
 it('changing another allocation preserves the exact DEVICE stay, occupant, bed, card and physical command facts',async()=>{
  const f=await fixture('PERSON',['RESERVED','RESERVED']),first=f.rows[0]!,second=f.rows[1]!;await withActualDeviceCards(f,[first],async ids=>{const before=await deviceRowSnapshot(first.stay,ids[0]!),version=(await handle.db.selectFrom('reservation').select('version').where('id','=',f.id).executeTakeFirstOrThrow()).version;const result=await command(db=>commitAllocation(db,f.id,version,[placement(first),placement(second,true)],actor));expect(result.stays.find(s=>s.id===first.stay)?.status).toBe('RESERVED');expect(await handle.db.selectFrom('room_stay').select('exclusive').where('reservation_id','=',f.id).where('room_id','=',second.room).where('status','=','RESERVED').where('active','=',true).execute()).toEqual([{exclusive:true}]);expect(await deviceRowSnapshot(first.stay,ids[0]!)).toEqual(before);});
 });
 it('preserving one DEVICE row cannot hide an omitted different DEVICE-card row; the entire rejected allocation is unchanged',async()=>{
  const f=await fixture('PERSON',['RESERVED','RESERVED']);await withActualDeviceCards(f,f.rows,async ids=>{const before=await Promise.all(f.rows.map((row,i)=>deviceRowSnapshot(row.stay,ids[i]!))),reservation=await handle.db.selectFrom('reservation').selectAll().where('id','=',f.id).executeTakeFirstOrThrow();await expect(command(db=>commitAllocation(db,f.id,reservation.version,[placement(f.rows[0]!)],actor))).rejects.toMatchObject({code:'CARD_RETURN_REQUIRED'});expect(await Promise.all(f.rows.map((row,i)=>deviceRowSnapshot(row.stay,ids[i]!)))).toEqual(before);expect(await handle.db.selectFrom('reservation').selectAll().where('id','=',f.id).executeTakeFirstOrThrow()).toEqual(reservation);});
 });
});
