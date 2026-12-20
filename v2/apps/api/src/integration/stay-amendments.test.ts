import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { StayPreviewResponseSchema } from '@hms/contracts';
import { extendStay, moveStay, previewStayAmendment } from '../stay-amendments.js';
import { markUnusedStay } from '../stay-operations.js';
import { handle, actor, now, later, command, fixture, current, checkin } from './stay-test-fixtures.js';
async function target(f:Awaited<ReturnType<typeof fixture>>){return command(async db=>{const room=randomUUID();const original=await db.selectFrom('room').selectAll().where('id','=',f.room).executeTakeFirstOrThrow();await db.insertInto('room').values({id:room,building_id:original.building_id,floor_id:original.floor_id,room_type_id:original.room_type_id,number:`合成换房${room.slice(0,6)}`,kind:'GUEST'}).execute();await db.insertInto('bed').values([0,1,2].map(i=>({id:randomUUID(),room_id:room,label:`合成目标床${i}`}))).execute();return room;});}
const occurrence={kind:'NOW' as const};
describe('STAY-03 STAY-04 atomic amendments on PostgreSQL',()=>{
 it('STAY-03 extends selected stay and claims without rewriting issued card validity',async()=>{
  const f=await fixture();await checkin(f);const r=await current(f.id),card=randomUUID(),valid='[2099-06-01T00:00:00Z,2099-06-04T00:00:00Z)';
  await handle.db.insertInto('key_card').values({id:card,room_stay_id:f.stay,room_id:f.room,valid,source:'MANUAL',issue_kind:'NEW'}).execute();
  await command(db=>extendStay(db,f.id,f.stay,actor,{expectedVersion:r.version,expectedStayVersion:r.stays[0]!.version,newTo:'2099-06-06',reason:'合成续住',occurrence},now));
  expect((await current(f.id)).stays[0]!.during.to).toBe('2099-06-06');const c=await handle.db.selectFrom('key_card').selectAll().where('id','=',card).executeTakeFirstOrThrow();expect(c.return_reason).toBe('EXTEND');expect(c.valid).toContain('2099-06-04');
 });
 it('STAY-04 selects only actual arrivals, links old/new occupants, and retains pending roommate',async()=>{
  const f=await fixture();await checkin(f,[f.occupants[0]!.id]);const room=await target(f),r=await current(f.id),targetStayId=randomUUID();
  await command(db=>moveStay(db,f.id,f.stay,actor,{expectedVersion:r.version,expectedStayVersion:r.stays[0]!.version,scope:'PEOPLE',occupantIds:[f.occupants[0]!.id],targetStayId,targetRoomId:room,targetRoomVersion:1,allocationMode:'SHARED',reason:'合成更换房间',occurrence,targetManualCards:[]},later));
  const updated=await current(f.id);expect(updated.stays.find(s=>s.id===f.stay)?.status).toBe('RESERVED');expect(updated.stays.find(s=>s.id===targetStayId)?.status).toBe('IN_HOUSE');
  const next=await handle.db.selectFrom('room_stay_occupant').selectAll().where('room_stay_id','=',targetStayId).execute();expect(next).toHaveLength(1);expect(next[0]?.previous_occupant_id).toBe(f.occupants[0]!.id);
  expect((await handle.db.selectFrom('room_stay_occupant').selectAll().where('id','=',f.occupants[1]!.id).executeTakeFirst())?.actual_check_in_at).toBeNull();
  await expect(command(db=>markUnusedStay(db,f.id,f.stay,actor,{expectedVersion:updated.version,reason:'合成不得抹历史'},later))).rejects.toMatchObject({code:'STAY_HISTORY_CONFLICT'});
 });
 it('STAY-04 KEY-09 moving preserves the old card as pending return and binds it only to the old stay',async()=>{
  const f=await fixture();await checkin(f);const card=randomUUID();await handle.db.insertInto('key_card').values({id:card,room_stay_id:f.stay,room_id:f.room,valid:'[2099-06-01T00:00:00Z,2099-06-04T00:00:00Z)',source:'MANUAL',issue_kind:'NEW'}).execute();const room=await target(f),r=await current(f.id),targetStayId=randomUUID();
  await command(db=>moveStay(db,f.id,f.stay,actor,{expectedVersion:r.version,expectedStayVersion:r.stays[0]!.version,scope:'ROOM',targetStayId,targetRoomId:room,targetRoomVersion:1,allocationMode:'SHARED',reason:'合成换房待收',occurrence,targetManualCards:[]},later));
  expect((await current(f.id)).stays.find(s=>s.id===targetStayId)?.status).toBe('IN_HOUSE');expect((await current(f.id)).stays.find(s=>s.id===f.stay)?.status).toBe('MOVED');
  expect(await handle.db.selectFrom('key_card').select(['state','room_id','room_stay_id','return_reason','return_required_at']).where('id','=',card).executeTakeFirstOrThrow()).toEqual({state:'ISSUED',room_id:f.room,room_stay_id:f.stay,return_reason:'MOVE',return_required_at:later});
 });
});

async function subsequent(f:Awaited<ReturnType<typeof fixture>>,kind:'BED'|'PERSON'|'OWN'){
 return command(async db=>{
  const id=kind==='OWN'?f.id:randomUUID(),room=kind==='PERSON'?await target(f):f.room,stay=randomUUID(),member=randomUUID(),occupant=randomUUID(),person=kind==='PERSON'?f.occupants[0]!.person:randomUUID(),during='[2099-06-04,2099-06-07)';
  if(kind==='OWN')await db.updateTable('reservation').set({during:'[2099-06-01,2099-06-07)'}).where('id','=',id).execute();else await db.insertInto('reservation').values({id,reference:`合成后续-${id}`,source:'FRONT_DESK',mode:'PERSON',during,created_by:actor}).execute();
  if(kind!=='PERSON')await db.insertInto('person').values({id:person,name:'合成后续客',gender:'MALE'}).execute();
  await db.insertInto('reservation_member').values({id:member,reservation_id:id,person_id:person,name_snapshot:'合成后续客',gender_snapshot:'MALE',during}).execute();
  const bed=kind==='PERSON'?(await db.selectFrom('bed').select('id').where('room_id','=',room).executeTakeFirstOrThrow()).id:f.beds[0]!;
  await db.insertInto('room_stay').values({id:stay,reservation_id:id,room_id:room,during,exclusive:false,gender_key:'MALE'}).execute();
  await db.insertInto('room_stay_occupant').values({id:occupant,member_id:member,person_id:person,reservation_id:id,room_stay_id:stay,room_id:room,bed_id:bed,during}).execute();
  await db.insertInto('bed_hold').values({id:randomUUID(),room_stay_id:stay,room_id:room,bed_id:bed,occupant_id:occupant,during,active:true}).execute();
  await db.insertInto('person_hold').values({id:randomUUID(),occupant_id:occupant,person_id:person,during,active:true}).execute();
  return {id,stay,reference:(await db.selectFrom('reservation').select('reference').where('id','=',id).executeTakeFirstOrThrow()).reference};
 });
}
describe('STAY-03 conflict explanation and concurrency',()=>{
 for(const kind of ['BED','PERSON','OWN'] as const)it(`STAY-03 ${kind} future conflict identifies the actual reservation and preserves both plans`,async()=>{
  const f=await fixture();await checkin(f);const other=await subsequent(f,kind),r=await current(f.id),input={expectedVersion:r.version,expectedStayVersion:r.stays.find(s=>s.id===f.stay)!.version,newTo:'2099-06-06',reason:'合成有冲突续住',occurrence};
  const preview=await command(db=>previewStayAmendment(db,f.id,f.stay,input,'EXTEND',later));
  expect(StayPreviewResponseSchema.parse(preview.body)).toMatchObject({allowed:false,issues:[{code:kind==='PERSON'?'PERSON_STAY_CONFLICT':'ALLOCATION_CAPACITY',reservationId:other.id,reservationReference:other.reference,conflictingStayId:other.stay,during:{from:'2099-06-04',to:'2099-06-07'}}]});
  await expect(command(db=>extendStay(db,f.id,f.stay,actor,input,later))).rejects.toMatchObject({code:kind==='PERSON'?'PERSON_STAY_CONFLICT':'ALLOCATION_CAPACITY'});
  expect((await current(f.id)).stays.find(s=>s.id===f.stay)!.during.to).toBe('2099-06-04');expect((await handle.db.selectFrom('room_stay').select('status').where('id','=',other.stay).executeTakeFirstOrThrow()).status).toBe('RESERVED');
 });
 it('STAY-03 two concurrent commands with the same observed version commit exactly one extension',async()=>{
  const f=await fixture();await checkin(f);const r=await current(f.id),input={expectedVersion:r.version,expectedStayVersion:r.stays[0]!.version,newTo:'2099-06-06',reason:'合成并发续住',occurrence};
  const results=await Promise.allSettled([command(db=>extendStay(db,f.id,f.stay,actor,input,later)),command(db=>extendStay(db,f.id,f.stay,actor,input,later))]);
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(results.find(r=>r.status==='rejected')).toMatchObject({reason:{code:'STALE_VERSION'}});
  expect(await handle.db.selectFrom('stay_event').select('id').where('room_stay_id','=',f.stay).where('type','=','EXTENDED').execute()).toHaveLength(1);
 });
});
