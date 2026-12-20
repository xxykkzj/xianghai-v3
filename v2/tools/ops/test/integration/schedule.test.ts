import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDatabase } from '@hms/db';
import { runScheduledOperation } from '../../src/schedule.js';
let h:ReturnType<typeof createDatabase>;beforeAll(()=>{h=createDatabase(inject('databaseUrl'));});afterAll(async()=>h.destroy());
describe('OPS-03 durable scheduler PostgreSQL concurrency and retry',()=>{
 it('two workers at the same instant execute a calendar slot once',async()=>{
  const date=new Date('2090-04-04T12:00:00Z');let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});let start!:()=>void;const entered=new Promise<void>(resolve=>{start=resolve;});let calls=0;
  const first=runScheduledOperation(h.db,'BACKUP',date,async()=>{calls++;start();await gate;return {metadata:{verified:true}};});await entered;
  try{expect((await runScheduledOperation(h.db,'BACKUP',date,async()=>{calls++;return {metadata:{}};})).state).toBe('SKIPPED');}finally{release();}
  expect((await first).state).toBe('SUCCEEDED');expect(calls).toBe(1);
 });
 it('a failure is persisted safely, retries increment the same period, and success is never repeated',async()=>{
  const date=new Date('2090-05-04T12:00:00Z');
  const failed=await runScheduledOperation(h.db,'RESTORE',date,async()=>{throw new Error('SYNTHETIC PRIVATE CONNECTION DETAIL');});expect(failed.state).toBe('FAILED');
  const row=await h.db.selectFrom('operational_run').selectAll().where('id','=',failed.id).executeTakeFirstOrThrow();expect(row.error_code).toBe('RESTORE_FAILED');expect(JSON.stringify(row)).not.toContain('PRIVATE');
  const retry=await runScheduledOperation(h.db,'RESTORE',new Date(date.getTime()+1000),async()=>({metadata:{checked:true}}));expect(retry).toEqual({state:'SUCCEEDED',id:failed.id});
  expect((await h.db.selectFrom('operational_run').select('attempts').where('id','=',failed.id).executeTakeFirstOrThrow()).attempts).toBe(2);
  expect((await runScheduledOperation(h.db,'RESTORE',new Date(date.getTime()+2000),async()=>{throw new Error('must not call');})).state).toBe('SKIPPED');
 });
 it('a late old worker cannot replace a newer completed attempt',async()=>{
  const date=new Date('2090-06-04T12:00:00Z');let release!:()=>void;let start!:()=>void;const gate=new Promise<void>(r=>{release=r;}),entered=new Promise<void>(r=>{start=r;});
  const old=runScheduledOperation(h.db,'BACKUP',date,async()=>{start();await gate;return {metadata:{old:true}};});await entered;
  const next=await runScheduledOperation(h.db,'BACKUP',new Date(date.getTime()+3_600_001),async()=>({metadata:{current:true}}));release();expect((await old).state).toBe('SKIPPED');expect(next.state).toBe('SUCCEEDED');
  expect((await h.db.selectFrom('operational_run').select('metadata').where('id','=',next.id).executeTakeFirstOrThrow()).metadata).toEqual({current:true});
 });
});
