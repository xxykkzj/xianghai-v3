import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, expect, inject, it, vi } from 'vitest';
import { createRuntime } from '../runtime.js';
import { businessDateAt } from '@hms/domain';
import { runStayRules, startStayRuleWorker } from '../stay-rules.js';
import { handle, fixture, checkin, current } from './stay-test-fixtures.js';
let runtime:Awaited<ReturnType<typeof createRuntime>>;beforeAll(async()=>{runtime=await createRuntime({connectionString:inject('databaseUrl'),origin:'http://127.0.0.1:5173',secureCookies:false,outboxQueue:`rules-${randomUUID()}`});});afterAll(async()=>runtime?.close());
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {resolve,promise};}
async function settings(noShow=true,auto=false){await handle.db.updateTable('stay_settings').set({no_show_enabled:noShow,no_show_local_time:'22:00',overdue_auto_checkout_enabled:auto}).where('singleton','=',true).execute();}
describe('STAY-07 STAY-08 OPS-06 real rule time boundaries',()=>{
 it('STAY-07 Beijing 21:59 remains reserved; 22:00 records no-show and repeated run has one outcome',async()=>{await settings();const f=await fixture();await runStayRules(runtime,new Date('2099-06-01T13:59:59Z'),[f.id]);expect((await current(f.id)).stays[0]!.status).toBe('RESERVED');await runStayRules(runtime,new Date('2099-06-01T14:00:00Z'),[f.id]);expect((await current(f.id)).stays[0]!.status).toBe('NO_SHOW');await runStayRules(runtime,new Date('2099-06-01T14:01:00Z'),[f.id]);expect(await handle.db.selectFrom('stay_rule_execution').select('id').where('subject_id','in',f.occupants.map(o=>o.id)).execute()).toHaveLength(2);expect(await handle.db.selectFrom('task').select('id').where('room_id','=',f.room).execute()).toHaveLength(0);});
 it('STAY-07 disabled does not mutate; unresolved cards retain occupancy then apply after same-day manual resolution',async()=>{const f=await fixture();await settings(false);const at=new Date('2099-06-01T14:00:00Z');await runStayRules(runtime,at,[f.id]);expect((await current(f.id)).stays[0]!.status).toBe('RESERVED');await settings();const card=randomUUID();await handle.db.insertInto('key_card').values({id:card,room_stay_id:f.stay,room_id:f.room,valid:'[2099-06-01T00:00:00Z,2099-06-04T00:00:00Z)',source:'MANUAL',issue_kind:'NEW'}).execute();await runStayRules(runtime,at,[f.id]);expect((await current(f.id)).stays[0]!.status).toBe('RESERVED');await handle.db.updateTable('key_card').set({state:'RETURNED'}).where('id','=',card).execute();await runStayRules(runtime,new Date('2099-06-01T14:02:00Z'),[f.id]);expect((await current(f.id)).stays[0]!.status).toBe('NO_SHOW');});
 it('STAY-07 partial actual arrival remains in house while only pending occupant becomes no-show',async()=>{await settings();const f=await fixture();await checkin(f,[f.occupants[0]!.id]);await runStayRules(runtime,new Date('2099-06-01T14:00:00Z'),[f.id]);const r=await current(f.id);expect(r.stays[0]!.status).toBe('IN_HOUSE');expect(r.stays[0]!.occupants?.map(o=>o.status).sort()).toEqual(['IN_HOUSE','NO_SHOW']);});
 it('STAY-08 departure day is not overdue; next day only notifies until auto-checkout explicitly enabled',async()=>{await settings();const f=await fixture();await checkin(f);await runStayRules(runtime,new Date('2099-06-04T14:00:00Z'),[f.id]);expect(await handle.db.selectFrom('stay_rule_execution').select('id').where('subject_id','in',f.occupants.map(o=>o.id)).execute()).toHaveLength(0);await runStayRules(runtime,new Date('2099-06-05T01:00:00Z'),[f.id]);expect((await current(f.id)).stays[0]!.status).toBe('IN_HOUSE');await settings(true,true);await runStayRules(runtime,new Date('2099-06-05T02:00:00Z'),[f.id]);expect((await current(f.id)).stays[0]!.status).toBe('CHECKED_OUT');expect(await handle.db.selectFrom('task').select('id').where('room_id','=',f.room).execute()).toHaveLength(1);await settings();});
});

describe('OPS-06 transactional rule execution',()=>{
 it('notification enqueue failure rolls back all state and retry produces one durable outcome',async()=>{
  await settings();const f=await fixture(),before=await current(f.id);const spy=vi.spyOn(runtime.boss,'send').mockResolvedValueOnce(null);
  try{await expect(runStayRules(runtime,new Date('2099-06-01T14:00:00Z'),[f.id])).resolves.toMatchObject({failed:1,recordingFailed:0});}finally{spy.mockRestore();}
  expect(await current(f.id)).toEqual(before);
  expect(await handle.db.selectFrom('stay_rule_execution').select('id').where('subject_id','in',f.occupants.map(o=>o.id)).execute()).toEqual([]);
  expect(await handle.db.selectFrom('audit_event').select('id').where('entity_id','=',f.stay).execute()).toEqual([]);
  expect(await handle.db.selectFrom('outbox').select('id').where(sql<boolean>`payload->>'entityId' = ${f.stay}`).execute()).toEqual([]);
  expect(await handle.db.selectFrom('bed_hold').select('id').where('room_stay_id','=',f.stay).where('active','=',true).execute()).toHaveLength(2);
  await runStayRules(runtime,new Date('2099-06-01T14:00:00Z'),[f.id]);await runStayRules(runtime,new Date('2099-06-01T14:01:00Z'),[f.id]);
  expect(await handle.db.selectFrom('stay_rule_execution').select('id').where('subject_id','in',f.occupants.map(o=>o.id)).execute()).toHaveLength(2);
  expect(await handle.db.selectFrom('outbox').select('id').where(sql<boolean>`payload->>'entityId' = ${f.stay}`).execute()).toHaveLength(2);
 });
 it('concurrent runners produce one outcome and notification per subject and date',async()=>{
  await settings();const f=await fixture();await Promise.all([runStayRules(runtime,new Date('2099-06-01T14:00:00Z'),[f.id]),runStayRules(runtime,new Date('2099-06-01T14:00:00Z'),[f.id])]);
  expect((await current(f.id)).stays[0]!.status).toBe('NO_SHOW');
  expect(await handle.db.selectFrom('stay_rule_execution').select('id').where('subject_id','in',f.occupants.map(o=>o.id)).execute()).toHaveLength(2);
  expect(await handle.db.selectFrom('outbox').select('id').where(sql<boolean>`payload->>'entityId' = ${f.stay}`).execute()).toHaveLength(2);
 });
 it('a setting writer acquired first blocks rules until the committed disable is visible',async()=>{
  await settings();const f=await fixture(),locked=deferred(),release=deferred();
  const writer=handle.db.transaction().execute(async db=>{await db.updateTable('stay_settings').set({no_show_enabled:false}).where('singleton','=',true).execute();locked.resolve();await release.promise;});
  await locked.promise;const runner=runStayRules(runtime,new Date('2099-06-01T14:00:00Z'),[f.id]);
  try{await expect.poll(async()=>{const r=await sql<{n:number}>`select count(*)::int n from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query like '%stay_settings%' and cardinality(pg_blocking_pids(pid))>0`.execute(handle.db);return r.rows[0]!.n;},{timeout:5000}).toBeGreaterThan(0);expect((await current(f.id)).stays[0]!.status).toBe('RESERVED');}finally{release.resolve();await writer;await runner;await settings();}
  expect((await current(f.id)).stays[0]!.status).toBe('RESERVED');expect(await handle.db.selectFrom('stay_rule_execution').select('id').where('subject_id','in',f.occupants.map(o=>o.id)).execute()).toEqual([]);
 });
});

it('OPS-06 scheduled worker registers Beijing cron and executes a durable job',async()=>{
 await settings();const from=businessDateAt(new Date(Date.now()-2*86_400_000)),to=businessDateAt(new Date(Date.now()+2*86_400_000));const f=await fixture(false,'PERSON','NONE',`[${from},${to})`);
 await startStayRuleWorker(runtime);const queue=`${runtime.outboxQueue}.stay-rules`;
 expect(await runtime.boss.getSchedules(queue)).toMatchObject([{name:queue,cron:'* * * * *',timezone:'Asia/Shanghai'}]);
 const job=await runtime.boss.send(queue,{});expect(job).not.toBeNull();
 await expect.poll(async()=>(await current(f.id)).stays[0]!.status,{timeout:10000}).toBe('NO_SHOW');
 expect(await handle.db.selectFrom('stay_rule_execution').select('id').where('subject_id','in',f.occupants.map(o=>o.id)).execute()).toHaveLength(2);
 await runtime.boss.unschedule(queue);
});
