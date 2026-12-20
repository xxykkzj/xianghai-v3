import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { businessDateAt } from '@hms/domain';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { OperationReceiptSchema, StayOperationResponseSchema, StaySettingsResponseSchema } from '@hms/contracts';
import { createDevelopmentApplication } from '../dev-application.js';
import { handle, fixture } from './stay-test-fixtures.js';
let app:Awaited<ReturnType<typeof createDevelopmentApplication>>;
const origin='http://127.0.0.1:5173';type Identity={cookie:string;csrf:string};let admin:Identity,front:Identity,housekeeping:Identity;
async function login(staffId:string){const result=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId}});expect(result.statusCode,result.body).toBe(201);return {cookie:result.cookies.map(c=>`${c.name}=${c.value}`).join('; '),csrf:result.json<{csrfToken:string}>().csrfToken};}
const write=(url:string,payload:object,who=front,key=randomUUID(),method:'POST'|'PUT'='POST')=>app.app.inject({method,url:'/api'+url,payload,headers:{origin,cookie:who.cookie,'x-csrf-token':who.csrf,'idempotency-key':key}});
beforeAll(async()=>{app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),personalData:integrationPersonalDataConfig(),origin,secureCookies:false,developmentKey:'synthetic-m3-stay-http-session-key-long'});admin=await login('00000000-0000-4000-8000-000000000001');front=await login('00000000-0000-4000-8000-000000000002');housekeeping=await login('00000000-0000-4000-8000-000000000003');});afterAll(async()=>app?.close());
describe('STAY-09 IAM operation boundaries over real HTTP',()=>{
 it('STAY-09 same UUID preserves the deterministic future-backfill refusal and safe receipt',async()=>{
  const f=await fixture();const body={expectedVersion:1,selections:[{scope:'PEOPLE',stayId:f.stay,expectedStayVersion:1,occupantIds:[f.occupants[0]!.id]}],occurrence:{kind:'BACKFILL',occurredAt:'2099-06-01T03:00:00Z',reason:'合成入住补登'}};
  const key=randomUUID();const results=await Promise.all([write(`/reservations/${f.id}/stays/check-in`,body,front,key),write(`/reservations/${f.id}/stays/check-in`,body,front,key)]);expect(results.map(r=>r.statusCode)).toEqual([400,400]);expect(results[0]!.json()).toEqual(results[1]!.json());
  const receipt=await app.app.inject({url:`/api/reservation-operations/${key}`,headers:{cookie:front.cookie}});expect(OperationReceiptSchema.parse(receipt.json())).toMatchObject({state:'COMPLETED',status:400});
  expect(await handle.db.selectFrom('stay_event').select('id').where('room_stay_id','=',f.stay).where('type','=','CHECKED_IN').execute()).toEqual([]);
 });
 it('IAM-02 housekeeping cannot see cards or stay tasks and front desk cannot change card expiry',async()=>{
  for(const url of ['/api/key-cards','/api/stay-settings','/api/stay-worklist'])expect((await app.app.inject({url,headers:{cookie:housekeeping.cookie}})).statusCode).toBe(403);
  const settings=StaySettingsResponseSchema.parse((await app.app.inject({url:'/api/stay-settings',headers:{cookie:admin.cookie}})).json()).settings;
  const {version,...fields}=settings;expect((await write('/stay-settings',{...fields,expectedVersion:version,reason:'合成越权拒绝'},front,randomUUID(),'PUT')).statusCode).toBe(403);
  const saved=await write('/stay-settings',{...fields,expectedVersion:version,reason:'合成管理员房卡设置审计'},admin,randomUUID(),'PUT');expect(saved.statusCode,saved.body).toBe(200);expect(StaySettingsResponseSchema.parse(saved.json()).settings.version).toBe(version+1);
 });
 it('STAY-05 completed unused response is typed and one operation receipt retains the whole result',async()=>{
  const f=await fixture();const key=randomUUID();const result=await write(`/reservations/${f.id}/stays/${f.stay}/unused`,{expectedVersion:1,reason:'合成HTTP未使用'},front,key);expect(result.statusCode,result.body).toBe(200);const body=StayOperationResponseSchema.parse(result.json());expect(body.reservation.stays[0]!.status).toBe('UNUSED');
  const receipt=OperationReceiptSchema.parse((await app.app.inject({url:`/api/reservation-operations/${key}`,headers:{cookie:front.cookie}})).json());expect(receipt).toMatchObject({state:'COMPLETED',status:200,body});
  expect((await write(`/reservations/${f.id}/cancel`,{expectedVersion:2,reason:'合成不同动作同UUID'},front,key)).statusCode).toBe(409);
 });
});

describe('STAY-09 committed HTTP recovery and concurrency',()=>{
 it('successful checkin and checkout replay the original result and cleaning without duplicate side effects',async()=>{
  const day=businessDateAt(new Date()),f=await fixture(false,'PERSON','NONE',`[${day},${businessDateAt(new Date(Date.now()+2*86_400_000))})`),inKey=randomUUID();
  const body={expectedVersion:1,selections:[{scope:'ROOM',stayId:f.stay,expectedStayVersion:1}],occurrence:{kind:'NOW'}};
  const arrivals=await Promise.all([write(`/reservations/${f.id}/stays/check-in`,body,front,inKey),write(`/reservations/${f.id}/stays/check-in`,body,front,inKey)]);expect(arrivals.map(r=>r.statusCode)).toEqual([200,200]);expect(arrivals[0]!.json()).toEqual(arrivals[1]!.json());
  const entered=StayOperationResponseSchema.parse(arrivals[0]!.json()),outKey=randomUUID(),outBody={expectedVersion:entered.reservation.version,selections:[{scope:'ROOM',stayId:f.stay,expectedStayVersion:entered.reservation.stays[0]!.version,capacityDisposition:'RELEASE',returnCardIds:[]}],occurrence:{kind:'NOW'}};
  const departures=await Promise.all([write(`/reservations/${f.id}/stays/check-out`,outBody,front,outKey),write(`/reservations/${f.id}/stays/check-out`,outBody,front,outKey)]);expect(departures.map(r=>r.statusCode)).toEqual([200,200]);expect(departures[0]!.json()).toEqual(departures[1]!.json());
  const receipt=OperationReceiptSchema.parse((await app.app.inject({url:`/api/reservation-operations/${outKey}`,headers:{cookie:front.cookie}})).json());expect(receipt).toMatchObject({state:'COMPLETED',status:200,body:departures[0]!.json()});
  expect(await handle.db.selectFrom('stay_event').select('id').where('room_stay_id','=',f.stay).where('type','=','CHECKED_IN').execute()).toHaveLength(2);
  expect(await handle.db.selectFrom('stay_event').select('id').where('room_stay_id','=',f.stay).where('type','=','CHECKED_OUT').execute()).toHaveLength(2);
  const tasks=await handle.db.selectFrom('task').select('id').where('room_id','=',f.room).execute();expect(tasks).toHaveLength(1);expect(await handle.db.selectFrom('task_source').select('id').where('task_id','=',tasks[0]!.id).execute()).toHaveLength(2);
 });
 it('different command UUIDs racing against one version get one success and one stale refusal',async()=>{
  const day=businessDateAt(new Date()),f=await fixture(false,'PERSON','NONE',`[${day},${businessDateAt(new Date(Date.now()+2*86_400_000))})`);const body={expectedVersion:1,selections:[{scope:'ROOM',stayId:f.stay,expectedStayVersion:1}],occurrence:{kind:'NOW'}};
  const results=await Promise.all([write(`/reservations/${f.id}/stays/check-in`,body),write(`/reservations/${f.id}/stays/check-in`,body)]);expect(results.map(r=>r.statusCode).sort()).toEqual([200,409]);expect(results.find(r=>r.statusCode===409)!.json()).toMatchObject({code:'STALE_VERSION'});
 });
});
