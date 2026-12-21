import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import type { ProviderApprovalEvent, ApprovalStreamProvider } from '@hms/contracts/server';
import { createApprovalStreamSimulator } from '@hms/simulators';
import { createDevelopmentApplication } from '../dev-application.js';
import { createRuntime, scopedApprovalQueue } from '../runtime.js';
import { startApprovalWorker } from '../approval-backfills.js';
import { startApprovalStream } from '../approval-stream.js';
import { asJson } from '../inventory-common.js';
import { syntheticApprovalForm, syntheticApprovalMapping } from '../../../../packages/domain/test/helpers/approval-form.js';
const scopeId=randomUUID();let app:Awaited<ReturnType<typeof createDevelopmentApplication>>;
beforeAll(async()=>{app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin:'http://127.0.0.1:5173',secureCookies:false,developmentKey:'synthetic-approval-stream-session-key',outboxQueue:'test.outbox.'+randomUUID(),approvalQueue:'test.approval.'+randomUUID(),approvals:{scopeId,activeKeyVersion:'test',encryptionKeys:{test:Buffer.alloc(32,84)},fingerprintKey:Buffer.alloc(32,85),provider:{getInstance:async()=>syntheticApprovalForm().form,listInstances:async()=>({instanceIds:[],nextCursor:null})}}});await app.runtime.db.insertInto('approval_mapping').values({id:randomUUID(),scope_id:scopeId,template_id:'synthetic-template',mapping:asJson({...syntheticApprovalMapping,templateId:'synthetic-template'}),created_by:'00000000-0000-4000-8000-000000000001',updated_by:'00000000-0000-4000-8000-000000000001'}).execute();});
afterAll(async()=>{await app?.close();});
function event():ProviderApprovalEvent{return{scopeId,eventId:randomUUID(),messageId:randomUUID(),instanceId:randomUUID(),templateId:'synthetic-template',action:'AGREE',occurredAt:new Date().toISOString(),raw:{synthetic:true}};}
async function until(check:()=>boolean|Promise<boolean>){const deadline=Date.now()+10000;while(Date.now()<deadline){if(await check())return;await new Promise(resolve=>setTimeout(resolve,10));}throw new Error('SYNTHETIC_STREAM_DEADLINE');}
it('APR-08 switching apps leaves pending backfills for their owner and resumes interrupted work', async () => {
 const owner = randomUUID(), other = randomUUID(), actor = '00000000-0000-4000-8000-000000000001';
 const listInstances = vi.fn(async () => ({ instanceIds: [], nextCursor: null }));
 const open = (scopeId: string) => createRuntime({
  connectionString: inject('databaseUrl'), origin: 'http://127.0.0.1:5173', secureCookies: false,
  approvals: { scopeId, activeKeyVersion: 'test', encryptionKeys: { test: Buffer.alloc(32,84) },
   fingerprintKey: Buffer.alloc(32,85), provider: { listInstances, getInstance: async () => syntheticApprovalForm().form } },
 });
 const db = app.runtime.db;
 const pending = randomUUID(), interrupted = randomUUID();
 await db.insertInto('approval_mapping').values({ id: randomUUID(), scope_id: owner,
  template_id: syntheticApprovalMapping.templateId, mapping: asJson(syntheticApprovalMapping), created_by: actor, updated_by: actor }).execute();
 for (const id of [pending, interrupted]) {
  await db.insertInto('approval_backfill').values({ id, scope_id: owner, actor_id: actor,
   from_at: '2026-10-01T00:00:00Z', to_at: '2026-10-02T00:00:00Z', template_ids: [syntheticApprovalMapping.templateId],
   state: id === pending ? 'PENDING' : 'RUNNING' }).execute();
 }
 const first = await open(owner);
 try {
  expect(first.approvalQueue).toBe(scopedApprovalQueue(owner));
  await first.boss.send(first.approvalQueue, { backfillId: pending });
 } finally { await first.close(); }
 const switched = await open(other);
 try {
  expect(switched.approvalQueue).not.toBe(first.approvalQueue);
  await startApprovalWorker(switched);
  expect(listInstances).not.toHaveBeenCalled();
  const jobs = await switched.pool.query("select state from m0_jobs.job where name=$1 and data->>'backfillId'=$2",
   [first.approvalQueue, pending]);
  expect(jobs.rows).toEqual([{ state: 'created' }]);
 } finally { await switched.close(); }
 const resumed = await open(owner);
 try {
  await startApprovalWorker(resumed);
  await until(async () => (await db.selectFrom('approval_backfill').select('id')
   .where('scope_id', '=', owner).where('state', '=', 'COMPLETED').execute()).length === 2);
  expect(listInstances).toHaveBeenCalledTimes(2);
 } finally { await resumed.close(); }
});

describe('APR-01 APR-08 durable stream acknowledgement and reconnect',()=>{
 it('APR-08 reconnects after disconnect, queue rollback and lost ACK; transport replay leaves one durable event and inbox',async()=>{
  const simulator=createApprovalStreamSimulator({disconnectFirst:1,acknowledgementFailures:1}),source=event(),observed:number[]=[];simulator.push(source);simulator.push(source);
  const stream:ApprovalStreamProvider={async connect(input){const connection=await simulator.connect(input);return{close:()=>connection.close(),events:(async function*(){for await(const delivery of connection.events){yield{event:delivery.event,ack:async()=>{observed.push((await app.runtime.db.selectFrom('approval_event').select('id').where('scope_id','=',scopeId).where('event_id','=',source.eventId).execute()).length);await delivery.ack();}};}})()};}};
  const send=vi.spyOn(app.runtime.boss,'send').mockRejectedValueOnce(new Error('SYNTHETIC_QUEUE_FAILURE')),runner=startApprovalStream(app.runtime,{provider:stream,reconnectDelayMs:10});
  try{await until(()=>simulator.snapshot().acknowledged===2);expect(send).toHaveBeenCalled();expect(observed.length).toBeGreaterThanOrEqual(3);expect(observed.every(count=>count===1)).toBe(true);expect(simulator.snapshot().connections).toBeGreaterThanOrEqual(4);expect(await app.runtime.db.selectFrom('approval_event').select('id').where('scope_id','=',scopeId).where('event_id','=',source.eventId).execute()).toHaveLength(1);expect(await app.runtime.db.selectFrom('approval_inbox').select('id').where('scope_id','=',scopeId).where('instance_id','=',source.instanceId).execute()).toHaveLength(1);}finally{send.mockRestore();await runner.stop();}
  expect(simulator.snapshot().activeConnections).toBe(0);const stopped=simulator.snapshot().connections;await new Promise(resolve=>setTimeout(resolve,40));expect(simulator.snapshot().connections).toBe(stopped);
 });
 it('APR-08 stop aborts an idle listener and closes its connection without acknowledging unseen events',async()=>{
  const simulator=createApprovalStreamSimulator(),runner=startApprovalStream(app.runtime,{provider:simulator,reconnectDelayMs:10});await until(()=>simulator.snapshot().activeConnections===1);await runner.stop();expect(simulator.snapshot()).toMatchObject({activeConnections:0,acknowledged:0});
 });
});
