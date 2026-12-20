import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { reservationInventoryFacts } from '../reservation-inventory-facts.js';
import { checkOutStays, markUnusedStay } from '../stay-operations.js';
import { handle, actor, now, later, command, fixture, current, checkin, checkout } from './stay-test-fixtures.js';
describe('STAY-01 STAY-02 STAY-05 STAY-06 real PostgreSQL operations',()=>{
 it('STAY-01 partial checkin counts only selected actual occupants and retains pending claims',async()=>{
  const f=await fixture();await checkin(f,[f.occupants[0]!.id]);
  const r=await current(f.id);expect(r.stays[0]!.status).toBe('IN_HOUSE');
  const rows=await handle.db.selectFrom('room_stay_occupant').selectAll().where('room_stay_id','=',f.stay).execute();
  expect(rows.filter(o=>o.actual_check_in_at)).toHaveLength(1);expect(rows.every(o=>o.active)).toBe(true);
 });
 it('STAY-01 MANUAL without a registered card rejects atomically',async()=>{
  const f=await fixture(false,'PERSON','MANUAL');await expect(checkin(f)).rejects.toMatchObject({code:'CARD_NOT_READY'});expect((await current(f.id)).stays[0]!.status).toBe('RESERVED');
 });
 it('STAY-02 partial shared checkout preserves roommate and creates one real cleaning source',async()=>{
  const f=await fixture();await checkin(f);await checkout(f,[f.occupants[0]!.id]);
  expect((await current(f.id)).stays[0]!.status).toBe('IN_HOUSE');
  expect(await handle.db.selectFrom('person_hold').select('id').where('occupant_id','=',f.occupants[0]!.id).where('active','=',true).execute()).toHaveLength(0);
  expect(await handle.db.selectFrom('person_hold').select('id').where('occupant_id','=',f.occupants[1]!.id).where('active','=',true).execute()).toHaveLength(1);
  expect(await handle.db.selectFrom('task').select('id').where('room_id','=',f.room).execute()).toHaveLength(1);
 });
 it('STAY-02 last actual departure with pending roommate returns parent to RESERVED without fake actual occupancy',async()=>{
  const f=await fixture();await checkin(f,[f.occupants[0]!.id]);await checkout(f,[f.occupants[0]!.id]);expect((await current(f.id)).stays[0]!.status).toBe('RESERVED');
 });
 it('STAY-02 exclusive last person requires explicit KEEP or RELEASE; KEEP retains capacity without people',async()=>{
  const f=await fixture(true);await checkin(f);await expect(checkout(f,f.occupants.map(o=>o.id))).rejects.toMatchObject({code:'CAPACITY_DISPOSITION_REQUIRED'});
  await checkout(f,f.occupants.map(o=>o.id),'KEEP');const r=await current(f.id);expect(r.stays[0]!.status).toBe('RESERVED');
  expect(await handle.db.selectFrom('room_stay_occupant').select('id').where('room_stay_id','=',f.stay).where('active','=',true).execute()).toHaveLength(0);
  expect(await handle.db.selectFrom('bed_hold').select('id').where('room_stay_id','=',f.stay).where('active','=',true).execute()).toHaveLength(3);
 });
 it('STAY-02 STAY-06 whole-room same-day departure releases all future holds, retains zero-night history, and coalesces cleaning',async()=>{
  const f=await fixture(true);await checkin(f);await checkout(f);
  const r=await current(f.id);expect(r.stays[0]!.status).toBe('CHECKED_OUT');expect(r.stays[0]!.during).toEqual({from:'2099-06-01',to:'2099-06-01'});
  expect(await handle.db.selectFrom('bed_hold').select('id').where('room_stay_id','=',f.stay).where('active','=',true).execute()).toHaveLength(0);
  expect(await handle.db.selectFrom('task').select('id').where('room_id','=',f.room).execute()).toHaveLength(1);
  expect(r.unassignedMemberIds).toEqual([]);
 });
 it('STAY-02 KEY-09 checkout preserves old issued card binding in pending return',async()=>{
  const f=await fixture();await checkin(f);const card=randomUUID();await handle.db.insertInto('key_card').values({id:card,room_stay_id:f.stay,room_id:f.room,valid:'[2099-06-01T00:00:00Z,2099-06-04T00:00:00Z)',source:'MANUAL',issue_kind:'NEW'}).execute();await checkout(f);
  expect(await handle.db.selectFrom('key_card').select(['room_stay_id','room_id','state','return_reason']).where('id','=',card).executeTakeFirst()).toEqual({room_stay_id:f.stay,room_id:f.room,state:'ISSUED',return_reason:'CHECKOUT'});
 });
 it('STAY-05 unused before arrival creates no cleaning, requires reason and preserves roster',async()=>{
  const f=await fixture();await command(db=>markUnusedStay(db,f.id,f.stay,actor,{expectedVersion:1,reason:'合成实际未到'},now));expect((await current(f.id)).stays[0]!.status).toBe('UNUSED');expect(await handle.db.selectFrom('task').select('id').where('room_id','=',f.room).execute()).toHaveLength(0);
 });
 it('STAY-05 mistaken checkin corrected as unused never creates cleaning',async()=>{
  const f=await fixture();await checkin(f);const r=await current(f.id);await command(db=>markUnusedStay(db,f.id,f.stay,actor,{expectedVersion:r.version,reason:'合成误登记入住'},later));expect((await current(f.id)).stays[0]!.status).toBe('UNUSED');expect(await handle.db.selectFrom('task').select('id').where('room_id','=',f.room).execute()).toHaveLength(0);
 });
 it('STAY-05 checked-out history correction preserves existing cleaning identity and sources',async()=>{
  const f=await fixture();await checkin(f);await checkout(f);const before=await handle.db.selectFrom('task').selectAll().where('room_id','=',f.room).execute();const r=await current(f.id);
  await command(db=>markUnusedStay(db,f.id,f.stay,actor,{expectedVersion:r.version,reason:'合成历史更正'},later));expect(await handle.db.selectFrom('task').selectAll().where('room_id','=',f.room).execute()).toEqual(before);
 });
 it('STAY-01 STAY-02 ROOM_BLOCK has no fabricated occupant mapping',async()=>{
  const f=await fixture(true,'ROOM_BLOCK');await checkin(f);await checkout(f);expect(await handle.db.selectFrom('room_stay_occupant').select('id').where('room_stay_id','=',f.stay).execute()).toHaveLength(0);expect((await current(f.id)).stays[0]!.status).toBe('CHECKED_OUT');
 });
});

describe('STAY-06 real-time history and backfill boundaries',()=>{
 it('STAY-06 retained capacity cannot be backfilled as released before it was retained',async()=>{
  const f=await fixture(true);await checkin(f);const r=await current(f.id);
  await command(db=>checkOutStays(db,f.id,actor,{expectedVersion:r.version,selections:[{scope:'PEOPLE',stayId:f.stay,expectedStayVersion:r.stays[0]!.version,occupantIds:f.occupants.map(o=>o.id),capacityDisposition:'KEEP',returnCardIds:[]}],occurrence:{kind:'NOW'}},new Date('2099-06-03T04:00:00Z')));
  const before=await current(f.id);
  await expect(command(db=>checkOutStays(db,f.id,actor,{expectedVersion:before.version,selections:[{scope:'ROOM',stayId:f.stay,expectedStayVersion:before.stays[0]!.version,capacityDisposition:'RELEASE',returnCardIds:[]}],occurrence:{kind:'BACKFILL',occurredAt:'2099-06-02T04:00:00Z',reason:'合成不可能的提前释放'}},new Date('2099-06-04T04:00:00Z')))).rejects.toMatchObject({code:'STAY_OCCURRENCE_INVALID'});
  expect(await current(f.id)).toEqual(before);
 });
 it('STAY-06 unordered individual backfills preserve the latest actual departure on the room',async()=>{
  const f=await fixture();await checkin(f);
  for(const [index,day] of [[1,'03'],[0,'02']] as const){const r=await current(f.id);await command(db=>checkOutStays(db,f.id,actor,{expectedVersion:r.version,selections:[{scope:'PEOPLE',stayId:f.stay,expectedStayVersion:r.stays[0]!.version,occupantIds:[f.occupants[index]!.id],returnCardIds:[]}],occurrence:{kind:'BACKFILL',occurredAt:`2099-06-${day}T04:00:00Z`,reason:'合成分人补登'}},new Date('2099-06-04T04:00:00Z')));}
  const r=await current(f.id);expect(r.stays[0]!.actualCheckOutAt).toBe('2099-06-03T04:00:00.000Z');expect(r.stays[0]!.during.to).toBe('2099-06-03');
  const facts=await reservationInventoryFacts(handle.db,[f.room]);expect(facts.get(f.room)!.cleaning[0]!.from).toBe('2099-06-02');
 });
});
