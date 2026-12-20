import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { TaskResponseSchema } from '@hms/contracts';
import { businessDateAt } from '@hms/domain';
import { digest } from '../security.js';
import { teamFixture, staff } from './team-test-fixtures.js';
let f:Awaited<ReturnType<typeof teamFixture>>;
beforeAll(async()=>{f=await teamFixture();});
afterAll(async()=>{await f?.app.close();});
async function fixture(type:'CLEANING'|'MAINTENANCE',latest:'CREATED'|'UPDATED'){
 return f.app.runtime.db.transaction().execute(async db=>{
  const building=randomUUID(),floor=randomUUID(),roomType=randomUUID(),room=randomUUID(),task=randomUUID(),closure=type==='MAINTENANCE'?randomUUID():null;
  await db.insertInto('building').values({id:building,name:`合成时钟楼${syntheticLabel(building)}`,key_mode:'NONE'}).execute();
  await db.insertInto('floor').values({id:floor,building_id:building,name:'合成时钟层'}).execute();
  await db.insertInto('room_type').values({id:roomType,name:`合成时钟房型${syntheticLabel(roomType)}`,default_bed_count:1,gender_policy:'ANY'}).execute();
  await db.insertInto('room').values({id:room,building_id:building,floor_id:floor,room_type_id:roomType,number:'合成时钟房',kind:'GUEST'}).execute();
  await db.insertInto('bed').values({id:randomUUID(),room_id:room,label:'合成床'}).execute();
  if(closure){const from=businessDateAt(new Date()),to=businessDateAt(new Date(Date.now()+86400000));await db.insertInto('room_closure').values({id:closure,room_id:room,type:'MAINTENANCE',during:`[${from},${to})`,reason:'合成时钟维护',created_by:staff.admin}).execute();}
  // A persisted DB time ahead of the current DB clock simulates rollback without changing the host clock.
  // Six fractional digits expose Date truncation; creation and last update are independently tested.
  const created=sql<Date>`date_trunc('second',clock_timestamp()) + interval '2 minutes 0.123456 seconds'`;
  const updated=latest==='UPDATED'?sql<Date>`date_trunc('second',clock_timestamp()) + interval '3 minutes 0.654321 seconds'`:created;
  await db.insertInto('task').values({id:task,room_id:room,type,closure_id:closure,created_at:created,updated_at:updated,created_by:staff.admin}).execute();
  const before=(await sql<{expected:string;clockBehind:boolean}>`select greatest(created_at,updated_at)::text as expected,clock_timestamp()<greatest(created_at,updated_at) as "clockBehind" from task where id=${task}`.execute(db)).rows[0]!;
  expect(before.clockBehind).toBe(true);return{task,closure,expected:before.expected};
 });
}
async function mini(){
 const employee=randomUUID(),binding=randomUUID(),token=randomBytes(32).toString('hex'),openid=digest(randomUUID());
 await f.app.runtime.db.insertInto('staff').values({id:employee,name:'合成时钟保洁'}).execute();
 await f.app.runtime.db.insertInto('staff_role').values({staff_id:employee,role:'HOUSEKEEPING'}).execute();
 await f.app.runtime.db.insertInto('wechat_binding').values({id:binding,staff_id:employee,openid_hmac:openid}).execute();
 await f.app.runtime.db.insertInto('mini_session').values({id:randomUUID(),token_hash:digest(token),code_hmac:digest(randomUUID()),openid_hmac:openid,binding_id:binding,purpose:'HOUSEKEEPING',expires_at:new Date(Date.now()+3600000)}).execute();return token;
}
it.each(['CREATED','UPDATED'] as const)('[HK-04][HK-06] Mini completion after DB clock rollback respects precise %s lower bound and returns a reusable API instant',async latest=>{
 const x=await fixture('CLEANING',latest),token=await mini(),key=randomUUID(),input={expectedVersion:1,confirmed:true};
 const call=()=>f.app.app.inject({method:'POST',url:`/api/mini/tasks/${x.task}/complete`,headers:{authorization:`Bearer ${token}`,'idempotency-key':key},payload:input});
 const response=await call();expect(response.statusCode,response.body).toBe(200);const task=TaskResponseSchema.parse(response.json()).task;expect(task.status).toBe('DONE');
 const persisted=(await sql<{completed:string;updated:string;ordered:boolean;extraMicros:string;apiExact:boolean}>`select completed_at::text as completed,updated_at::text as updated,completed_at>=created_at and completed_at>=updated_at as ordered,extract(epoch from (completed_at-${x.expected}::timestamptz))*1000000 as "extraMicros",completed_at=${task.completedAt}::timestamptz as "apiExact" from task where id=${x.task}`.execute(f.app.runtime.db)).rows[0]!;
 expect(persisted.ordered).toBe(true);expect(persisted.apiExact).toBe(true);expect(persisted.completed).toBe(persisted.updated);expect(Number(persisted.extraMicros)).toBeGreaterThanOrEqual(0);expect(Number(persisted.extraMicros)).toBeLessThan(1000);expect((await call()).json()).toEqual(response.json());
 expect(await f.app.runtime.db.selectFrom('audit_event').select('id').where('entity_id','=',x.task).where('action','=','task.complete').execute()).toHaveLength(1);
});
it('[HK-05] Web maintenance completion after DB clock rollback keeps completion, release and closure cancellation identical at a reusable API instant',async()=>{
 const x=await fixture('MAINTENANCE','UPDATED');const response=await f.write(`/tasks/${x.task}/complete`,{expectedVersion:1,confirmed:true},f.admin);expect(response.statusCode,response.body).toBe(200);
 const task=TaskResponseSchema.parse(response.json()).task;expect(task.status).toBe('DONE');
 const result=(await sql<{completed:string;updated:string;released:string;cancelled:string;active:boolean;ordered:boolean;extraMicros:string;apiExact:boolean}>`select t.completed_at::text as completed,t.updated_at::text as updated,t.blocking_released_at::text as released,c.cancelled_at::text as cancelled,c.active,t.completed_at>=t.created_at and t.completed_at>=t.updated_at as ordered,extract(epoch from (t.completed_at-${x.expected}::timestamptz))*1000000 as "extraMicros",t.completed_at=${task.completedAt}::timestamptz as "apiExact" from task t join room_closure c on c.id=t.closure_id where t.id=${x.task}`.execute(f.app.runtime.db)).rows[0]!;
 expect(result.active).toBe(false);expect(result.ordered).toBe(true);expect(result.apiExact).toBe(true);expect([result.updated,result.released,result.cancelled]).toEqual([result.completed,result.completed,result.completed]);expect(Number(result.extraMicros)).toBeGreaterThanOrEqual(0);expect(Number(result.extraMicros)).toBeLessThan(1000);
});
