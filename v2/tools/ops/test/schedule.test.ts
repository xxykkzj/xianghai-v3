import { describe, expect, it } from 'vitest';
import { operationalPeriod, summarizeOperations, type OperationObservation } from '../src/schedule.js';
describe('OPS-03 OPS-04 durable operational schedule and safe alerts',()=>{
 it('uses Beijing calendar day and month at their exact boundary',()=>{
  expect(operationalPeriod('BACKUP',new Date('2026-01-31T15:59:59Z'))).toBe('2026-01-31');
  expect(operationalPeriod('BACKUP',new Date('2026-01-31T16:00:00Z'))).toBe('2026-02-01');
  expect(operationalPeriod('RESTORE',new Date('2026-01-31T16:00:00Z'))).toBe('2026-02');
  expect(()=>operationalPeriod('BACKUP',new Date('invalid'))).toThrow('OPERATION_CLOCK_INVALID');
 });
 it('distinguishes missing, overdue, failed and stalled without raw errors or storage paths',()=>{
  const now=new Date('2026-02-01T16:00:00Z');const rows:OperationObservation[]=[
   {kind:'BACKUP',period:'2026-02-01',state:'SUCCEEDED',started_at:new Date('2026-02-01T00:00:00Z'),finished_at:new Date('2026-02-01T00:01:00Z'),lease_until:new Date('2026-02-01T01:00:00Z')},
   {kind:'BACKUP',period:'2026-02-02',state:'FAILED',started_at:new Date('2026-02-01T15:55:00Z'),finished_at:new Date('2026-02-01T15:56:00Z'),lease_until:new Date('2026-02-01T16:55:00Z')},
   {kind:'RESTORE',period:'2026-02',state:'RUNNING',started_at:new Date('2026-02-01T13:00:00Z'),finished_at:null,lease_until:new Date('2026-02-01T14:00:00Z')},
  ];
  const health=summarizeOperations(rows,now,true);
  expect(health.alerts).toEqual(['BACKUP_OVERDUE','BACKUP_FAILED','RESTORE_MISSING','RESTORE_STALLED']);
  expect(health.backup).toMatchObject({due:true,lastState:'FAILED'});expect(health.recoveryRequired).toBe(true);expect(health.automaticDeletionEnabled).toBe(false);
 });
 it('same-period successful runs need no repeated execution; next calendar period does',()=>{
  const now=new Date('2026-03-02T01:00:00Z');const rows:OperationObservation[]=['BACKUP','RESTORE'].map(kind=>({kind:kind as 'BACKUP'|'RESTORE',period:kind==='BACKUP'?'2026-03-02':'2026-03',state:'SUCCEEDED',started_at:now,finished_at:now,lease_until:new Date(now.getTime()+60_000)}));
  expect(summarizeOperations(rows,now,false).alerts).toEqual([]);
  expect(summarizeOperations(rows,new Date('2026-03-02T16:00:00Z'),false).backup.due).toBe(true);
  expect(summarizeOperations(rows,new Date('2026-04-01T00:00:00Z'),false).restore.due).toBe(true);
 });
});
