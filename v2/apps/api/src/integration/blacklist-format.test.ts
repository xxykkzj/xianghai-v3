import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { ReservationResponseSchema, type Reservation } from '@hms/contracts';
import { teamFixture, teamPayload } from './team-test-fixtures.js';
let f: Awaited<ReturnType<typeof teamFixture>>;
beforeAll(async()=>{f=await teamFixture();});afterAll(async()=>{await f?.app.close();});
async function order(phone:string|null,name?:string) {
 const payload=teamPayload(1,'PERSON');payload.members[0]!.name=name??'合成格式核对'+randomUUID().slice(0,8);
 return f.create({...payload,members:payload.members.map(member=>({...member,phone}))});
}
async function current(id:string){const result=await f.read('/reservations/'+id);expect(result.statusCode,result.body).toBe(200);return ReservationResponseSchema.parse(result.json()).reservation;}
function clearance(r:Reservation){const m=r.members[0]!;return {expectedVersion:r.version,expectedPersonVersion:m.blacklistPersonVersion,expectedMatches:m.blacklistMatches.map(({id,version,kind})=>({id,version,kind})),reason:'合成格式核对记录'};}
async function hit(r:Reservation,phone:string|null,name=r.members[0]!.name){const id=randomUUID();await f.app.runtime.db.insertInto('blacklist_entry').values({id,name,phone,reason:'合成逐人风险核对'}).execute();return id;}
describe('IDC-03 PPL-03 M9-R1 S1 equivalent match formatting keeps Q13 authorization',()=>{
 it.each([
  ['13800000000','138-0000-0000'],['13800000000','138 0000 0000'],['13800000000','+86 13800000000'],
  ['0086 13800000000','13800000000'],['86 13800000000','(138)00000000'],['13800000000','13800000000'],
 ])('equivalent legacy/member phones %s and %s are EXACT and front desk is refused',async(memberPhone,entryPhone)=>{
  const r=await order(memberPhone),id=await hit(r,entryPhone),view=await current(r.id),member=view.members[0]!;
  expect(member.blacklistMatches).toEqual([expect.objectContaining({id,kind:'EXACT'})]);expect(member.blacklistClearanceRequirement).toBe('ADMIN');
  const result=await f.write('/reservations/'+r.id+'/members/'+member.id+'/blacklist-clearance',clearance(view));expect(result.statusCode,result.body).toBe(403);
  expect((await current(r.id)).members[0]!.blacklistCleared).toBe(false);
  expect(await f.app.runtime.db.selectFrom('blacklist_entry').select(['name','phone']).where('id','=',id).executeTakeFirstOrThrow()).toEqual({name:member.name,phone:entryPhone});
  expect((await f.app.runtime.db.selectFrom('reservation_member').select('phone_snapshot').where('id','=',member.id).executeTakeFirstOrThrow()).phone_snapshot).toBe(memberPhone);
 });
 it.each([['13800000000','13800000001'],['13800000000','+88613800000000'],['13800000000','86138000000000 ext'],[null,null]])('genuinely distinct/absent phones remain name-only POSSIBLE',async(memberPhone,entryPhone)=>{
  const r=await order(memberPhone);await hit(r,entryPhone);const view=await current(r.id);
  expect(view.members[0]!.blacklistMatches.map(m=>m.kind)).toEqual(['POSSIBLE']);expect(view.members[0]!.blacklistClearanceRequirement).toBe('STAFF');
 });
 it.each(['space','ideographic','width'])('name %s variants are visible possible matches without merging people',async(kind)=>{
  const suffix=randomUUID().slice(0,8),base='合成ＡＢ'+suffix,name=kind==='width'?'合成AB'+suffix:base;
  const entry=kind==='space'?'合成 ＡＢ'+suffix:kind==='ideographic'?'合成　ＡＢ'+suffix:base;
  const r=await order(null,name);await hit(r,null,entry);const view=await current(r.id);
  expect(view.members[0]!.blacklistMatches.map(m=>m.kind)).toEqual(['POSSIBLE']);expect(view.members[0]!.blacklistClearanceRequirement).toBe('STAFF');
  expect(view.members[0]!.name).toBe(name);expect(view.members[0]!.personId).toBe(r.members[0]!.personId);
 });
 it('changed canonical match kind invalidates historical POSSIBLE clearance without changing stored entry versions',async()=>{
  const r=await order('13800000000'),id=await hit(r,'+86 13800000000'),m=r.members[0]!;
  await f.app.runtime.db.updateTable('reservation_member').set({blacklist_override_by:'00000000-0000-4000-8000-000000000002',blacklist_override_reason:'synthetic historical verification',blacklist_override_matches:sql`${JSON.stringify([{id,version:1,kind:'POSSIBLE'}])}::jsonb`,blacklist_override_person_version:m.blacklistPersonVersion}).where('id','=',m.id).execute();
  const view=await current(r.id);expect(view.members[0]!.blacklistCleared).toBe(false);expect(view.members[0]!.blacklistClearanceRequirement).toBe('ADMIN');
  const path='/reservations/'+r.id+'/members/'+m.id+'/blacklist-clearance';
  expect((await f.write(path,clearance(view))).statusCode).toBe(403);
  const result=await f.write(path,clearance(view),f.admin);expect(result.statusCode,result.body).toBe(200);expect(ReservationResponseSchema.parse(result.json()).reservation.members[0]!.blacklistCleared).toBe(true);
 });
 it('canonical names count all 101 matches and cannot authorize a partial list',async()=>{
  const r=await order(null),name=r.members[0]!.name;
  await f.app.runtime.db.insertInto('blacklist_entry').values(Array.from({length:101},()=>({id:randomUUID(),name:name.slice(0,2)+'　'+name.slice(2),reason:'合成多条核对'}))).execute();
  const view=await current(r.id),m=view.members[0]!;
  expect(m.blacklistMatchCount).toBe(101);expect(m.blacklistMatchesComplete).toBe(false);expect(m.blacklistMatches).toHaveLength(100);
  for(const actor of [f.front,f.admin])expect((await f.write('/reservations/'+r.id+'/members/'+m.id+'/blacklist-clearance',clearance(view),actor)).statusCode).toBe(409);
 });
 it('all specified Unicode whitespace is locale-independent; same phone alone never creates a name match',async()=>{
  const spaces='\u0009\u000a\u000b\u000c\u000d\u0020\u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
  const r=await order('13800000000'),name=r.members[0]!.name;
  const id=await hit(r,'13800000000',name.slice(0,2)+spaces+name.slice(2));
  const unrelated=await hit(r,'13800000000','合成完全不同的姓名'+randomUUID().slice(0,8));
  const view=await current(r.id);expect(view.members[0]!.blacklistMatches).toEqual([expect.objectContaining({id,kind:'EXACT'})]);expect(view.members[0]!.blacklistMatches.some(m=>m.id===unrelated)).toBe(false);
 });
});
