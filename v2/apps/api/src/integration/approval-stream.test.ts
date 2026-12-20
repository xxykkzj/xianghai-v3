import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import type { ProviderApprovalEvent, ApprovalStreamProvider } from '@hms/contracts/server';
import { createApprovalStreamSimulator } from '@hms/simulators';
import { createDevelopmentApplication } from '../dev-application.js';
import { startApprovalStream } from '../approval-stream.js';
import { asJson } from '../inventory-common.js';
import { syntheticApprovalForm, syntheticApprovalMapping } from '../../../../packages/domain/test/helpers/approval-form.js';
const scopeId=randomUUID();let app:Awaited<ReturnType<typeof createDevelopmentApplication>>;
beforeAll(async()=>{app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin:'http://127.0.0.1:5173',secureCookies:false,developmentKey:'synthetic-approval-stream-session-key',outboxQueue:'test.outbox.'+randomUUID(),approvalQueue:'test.approval.'+randomUUID(),approvals:{scopeId,activeKeyVersion:'test',encryptionKeys:{test:Buffer.alloc(32,84)},fingerprintKey:Buffer.alloc(32,85),provider:{getInstance:async()=>syntheticApprovalForm().form,listInstances:async()=>({instanceIds:[],nextCursor:null})}}});await app.runtime.db.insertInto('approval_mapping').values({id:randomUUID(),scope_id:scopeId,template_id:'synthetic-template',mapping:asJson({...syntheticApprovalMapping,templateId:'synthetic-template'}),created_by:'00000000-0000-4000-8000-000000000001',updated_by:'00000000-0000-4000-8000-000000000001'}).execute();});
afterAll(async()=>{await app?.close();});
function event():ProviderApprovalEvent{return{scopeId,eventId:randomUUID(),messageId:randomUUID(),instanceId:randomUUID(),templateId:'synthetic-template',action:'AGREE',occurredAt:new Date().toISOString(),raw:{synthetic:true}};}
async function until(check:()=>boolean|Promise<boolean>){const deadline=Date.now()+10000;while(Date.now()<deadline){if(await check())return;await new Promise(resolve=>setTimeout(resolve,10));}throw new Error('SYNTHETIC_STREAM_DEADLINE');}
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
