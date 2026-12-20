import { randomUUID } from 'node:crypto';
import { afterAll,beforeAll,describe,expect,inject,it,vi } from 'vitest';
import { ReservationResponseSchema,StayOperationResponseSchema,StayPreviewResponseSchema } from '@hms/contracts';
import { createDevelopmentApplication } from '../dev-application.js';
import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { actor,fixture,handle } from './stay-test-fixtures.js';
import * as stayCommon from '../stay-common.js';
import { describeActualUse } from '../../../web/src/stays/time.js';
const day='2026-10-03',origin='http://127.0.0.1:5173';
let app:Awaited<ReturnType<typeof createDevelopmentApplication>>,cookie:string,csrf:string;
beforeAll(async()=>{app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),personalData:integrationPersonalDataConfig(),origin,secureCookies:false,developmentKey:'synthetic-midnight-http-clock-key-long'});const response=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId:actor}});expect(response.statusCode).toBe(201);cookie=response.cookies.map(c=>`${c.name}=${c.value}`).join('; ');csrf=response.json<{csrfToken:string}>().csrfToken;});
afterAll(async()=>app?.close());
const write=(url:string,payload:object)=>app.app.inject({method:'POST',url:'/api'+url,payload,headers:{origin,cookie,'x-csrf-token':csrf,'idempotency-key':randomUUID()}});
async function target(source:string){return handle.db.transaction().execute(async db=>{const original=await db.selectFrom('room').selectAll().where('id','=',source).executeTakeFirstOrThrow();const id=randomUUID();await db.insertInto('room').values({id,building_id:original.building_id,floor_id:original.floor_id,room_type_id:original.room_type_id,number:`合成跨日目标${id.slice(0,6)}`,kind:'GUEST'}).execute();await db.insertInto('bed').values([0,1,2].map(i=>({id:randomUUID(),room_id:id,label:`合成目标床${i}`}))).execute();return id;});}
async function exerciseHistory(times: { checkIn: string; preview: string; firstMove: string; secondMove: string; checkout: string }, crossMidnight: boolean) {
 const f=await fixture(true,'PERSON','NONE','[2026-10-03,2026-10-06)');
 const targetRooms=[await target(f.room),await target(f.room)],stayIds=[f.stay];
 let at=new Date(times.checkIn);const clock=vi.spyOn(stayCommon,'stayClock').mockImplementation(async()=>new Date(at));
 try {
  const incoming=await write(`/reservations/${f.id}/stays/check-in`,{expectedVersion:1,selections:[{scope:'ROOM',stayId:f.stay,expectedStayVersion:1}],occurrence:{kind:'NOW'}});
  expect(incoming.statusCode,incoming.body).toBe(200);let state=StayOperationResponseSchema.parse(incoming.json());
  expect(state.operation.occurredAt).toBe(new Date(times.checkIn).toISOString());
  for(const [index,room] of targetRooms.entries()) {
   const stayId=stayIds[index]!,stay=state.reservation.stays.find(s=>s.id===stayId)!,nextId=randomUUID();
   const move={expectedVersion:state.reservation.version,expectedStayVersion:stay.version,scope:'ROOM',targetStayId:nextId,targetRoomId:room,targetRoomVersion:1,allocationMode:'EXCLUSIVE',reason:'合成受控实际换房',occurrence:{kind:'NOW'},targetManualCards:[]};
   at=new Date(index===0?times.preview:times.secondMove);
   const preview=await write(`/reservations/${f.id}/stays/${stayId}/move/preview`,move);expect(preview.statusCode,preview.body).toBe(200);expect(StayPreviewResponseSchema.parse(preview.json()).allowed).toBe(true);
   at=new Date(index===0?times.firstMove:times.secondMove);
   const result=await write(`/reservations/${f.id}/stays/${stayId}/move`,move);expect(result.statusCode,result.body).toBe(200);state=StayOperationResponseSchema.parse(result.json());
   expect(state.operation.occurredAt).toBe(at.toISOString());stayIds.push(nextId);
   const closed=state.reservation.stays.find(s=>s.id===stayId)!,next=state.reservation.stays.find(s=>s.id===nextId)!;
   expect(closed.status).toBe('MOVED');expect(closed.actualCheckOutAt).toBe(at.toISOString());
   expect(describeActualUse(closed.actualCheckInAt,closed.actualCheckOutAt)).toBe(index===0&&crossMidnight?'实际使用 1 晚':'同日实际使用 · 0 晚');
   expect(next).toMatchObject({previousStayId:stayId,status:'IN_HOUSE',actualCheckInAt:at.toISOString(),actualCheckOutAt:null});
   expect(closed.nextStayIds).toEqual([nextId]);
   expect(next.occupants).toHaveLength(2);expect(next.occupants!.every(o=>o.active&&o.status==='IN_HOUSE')).toBe(true);
   for(const person of next.occupants!)expect(person.previousOccupantId).toBe(closed.occupants!.find(o=>o.personId===person.personId)!.id);
   expect(await handle.db.selectFrom('bed_hold').select('id').where('room_stay_id','=',stayId).where('active','=',true).execute()).toEqual([]);
   expect(await handle.db.selectFrom('bed_hold').select('id').where('room_stay_id','=',nextId).where('active','=',true).execute()).toHaveLength(3);
  }
  const last=state.reservation.stays.find(s=>s.id===stayIds[2])!;at=new Date(times.checkout);
  const result=await write(`/reservations/${f.id}/stays/check-out`,{expectedVersion:state.reservation.version,selections:[{scope:'ROOM',stayId:last.id,expectedStayVersion:last.version,capacityDisposition:'RELEASE',returnCardIds:[]}],occurrence:{kind:'NOW'}});
  expect(result.statusCode,result.body).toBe(200);state=StayOperationResponseSchema.parse(result.json());expect(state.operation.occurredAt).toBe(at.toISOString());expect(clock).toHaveBeenCalledTimes(6);
  const stored=ReservationResponseSchema.parse((await app.app.inject({url:`/api/reservations/${f.id}`,headers:{cookie}})).json()).reservation;
  expect(stored).toEqual(state.reservation);expect(stored.stays).toHaveLength(3);
  const closingDay=crossMidnight?'2026-10-04':day;
  for(const [index,id] of stayIds.entries()) {
   const stay=stored.stays.find(s=>s.id===id)!;
   const from=index===0?day:closingDay,out=index===0?times.firstMove:index===1?times.secondMove:times.checkout;
   expect(stay).toMatchObject({status:index===2?'CHECKED_OUT':'MOVED',during:{from,to:closingDay},emptyOn:index===0&&crossMidnight?null:closingDay,originalDuring:{from,to:'2026-10-06'},actualCheckInAt:new Date(index===0?times.checkIn:index===1?times.firstMove:times.secondMove).toISOString(),actualCheckOutAt:new Date(out).toISOString()});
   expect(describeActualUse(stay.actualCheckInAt,stay.actualCheckOutAt)).toBe(index===0&&crossMidnight?'实际使用 1 晚':'同日实际使用 · 0 晚');
   for(const occupant of stay.occupants!)expect(occupant).toMatchObject({active:false,status:index===2?'CHECKED_OUT':'MOVED',during:stay.during,emptyOn:stay.emptyOn,actualCheckInAt:stay.actualCheckInAt,actualCheckOutAt:stay.actualCheckOutAt});
  }
  const occupants=await handle.db.selectFrom('room_stay_occupant').select(['id','active']).where('reservation_id','=',f.id).execute();expect(occupants).toHaveLength(6);expect(occupants.every(o=>!o.active)).toBe(true);
  expect(await handle.db.selectFrom('bed_hold').select('id').where('room_stay_id','in',stayIds).where('active','=',true).execute()).toEqual([]);
  expect(await handle.db.selectFrom('person_hold').select('id').where('occupant_id','in',occupants.map(o=>o.id)).where('active','=',true).execute()).toEqual([]);
  const tasks=await handle.db.selectFrom('task').select(['id','room_id','status']).where('room_id','in',[f.room,...targetRooms]).where('type','=','CLEANING').execute();expect(tasks).toHaveLength(3);expect(tasks.every(t=>t.status==='PENDING')).toBe(true);
  const sources=await handle.db.selectFrom('task_source').innerJoin('stay_event','stay_event.id','task_source.stay_event_id').select(['task_source.task_id','task_source.room_stay_id','task_source.occupant_id','stay_event.type','stay_event.occurred_at']).where('task_source.room_stay_id','in',stayIds).execute();expect(sources).toHaveLength(6);
  for(const [index,id] of stayIds.entries()) {
   const own=sources.filter(s=>s.room_stay_id===id),task=tasks.find(t=>t.room_id===[f.room,...targetRooms][index])!;
   expect(own).toHaveLength(2);expect(new Set(own.map(s=>s.occupant_id)).size).toBe(2);
   for(const source of own){expect(source.task_id).toBe(task.id);expect(source.type).toBe(index===2?'CHECKED_OUT':'MOVED');expect(source.occurred_at.toISOString()).toBe(new Date(index===0?times.firstMove:index===1?times.secondMove:times.checkout).toISOString());}
  }
  const unused=await write(`/reservations/${f.id}/stays/${f.stay}/unused`,{expectedVersion:stored.version,expectedStayVersion:stored.stays.find(s=>s.id===f.stay)!.version,reason:'合成验证不能抹去换房历史',occurrence:{kind:'NOW'}});
  expect(unused.statusCode).toBe(409);expect(unused.json<{code:string}>().code).toBe('STAY_STATE_CONFLICT');
  const unchanged=ReservationResponseSchema.parse((await app.app.inject({url:`/api/reservations/${f.id}`,headers:{cookie}})).json()).reservation;expect(unchanged).toEqual(stored);
 } finally { clock.mockRestore(); }
}
describe('STAY-04 STAY-06 controlled NOW midnight over real HTTP and PostgreSQL',()=>{
 it('STAY-04 STAY-06 midnight between move preview and commit records one night then preserves same-day zero-night successors',async()=>{
  await exerciseHistory({checkIn:`${day}T15:59:57Z`,preview:`${day}T15:59:59Z`,firstMove:`${day}T16:00:01Z`,secondMove:`${day}T16:00:02Z`,checkout:`${day}T16:00:03Z`},true);
 });
 it('STAY-04 STAY-06 same-day NOW check-in two moves and checkout keep all three zero-night histories and cleaning sources',async()=>{
  await exerciseHistory({checkIn:`${day}T02:00:00Z`,preview:`${day}T02:59:59Z`,firstMove:`${day}T03:00:00Z`,secondMove:`${day}T04:00:00Z`,checkout:`${day}T05:00:00Z`},false);
 });
});
