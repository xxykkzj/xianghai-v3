import { cutoverChanges } from '../../src/cutover.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDatabase } from '@hms/db';
let h:ReturnType<typeof createDatabase>;
beforeAll(()=>{h=createDatabase(inject('databaseUrl'));});afterAll(async()=>h.destroy());
describe('OPS-02 OPS-03 OPS-04 operational lifecycle database',()=>{
 it('accepts an explicit PRODUCTION marker and records a quarantine flag without changing the original marker',async()=>{
  const c=await h.pool.connect();try{await c.query('BEGIN');
   await c.query("UPDATE environment_marker SET purpose='PRODUCTION'");
   const {rows}=await c.query<{purpose:string;recovery_required:boolean}>('SELECT purpose,recovery_required FROM environment_marker');
   expect(rows[0]).toMatchObject({purpose:'PRODUCTION',recovery_required:false});
   await c.query('UPDATE environment_marker SET recovery_required=true');
   expect((await c.query<{recovery_required:boolean}>('SELECT recovery_required FROM environment_marker')).rows[0]?.recovery_required).toBe(true);
  }finally{await c.query('ROLLBACK');c.release();}
 });
 it('persists one scheduled backup per business day and refuses duplicate period records',async()=>{
  const c=await h.pool.connect();try{await c.query('BEGIN');
   const id=randomUUID();await c.query("INSERT INTO operational_run(id,kind,period,state,started_at,lease_until) VALUES($1,'BACKUP','2099-01-01','RUNNING',now(),now()+interval '1 hour')",[id]);
   expect((await c.query<{id:string}>('SELECT id FROM operational_run WHERE id=$1',[id])).rows[0]?.id).toBe(id);
   await c.query('SAVEPOINT duplicate');
   await expect(c.query("INSERT INTO operational_run(id,kind,period,state,started_at,lease_until) VALUES($1,'BACKUP','2099-01-01','RUNNING',now(),now()+interval '1 hour')",[randomUUID()])).rejects.toMatchObject({code:'23505'});
   await c.query('ROLLBACK TO SAVEPOINT duplicate');
  }finally{await c.query('ROLLBACK');c.release();}
 });
 it('retains a controlled cleanup manifest separately from append-only audit and disabled automatic deletion',async()=>{
  const c=await h.pool.connect();try{await c.query('BEGIN');const id=randomUUID();
   await c.query("INSERT INTO retention_run(id,actor_id,snapshot,cutoff,manifest,state) VALUES($1,$2,$3,now(),$4,'PREVIEW')",[id,'00000000-0000-4000-8000-000000000001','a'.repeat(64),JSON.stringify({entries:[]})]);
   expect((await c.query<{state:string}>('SELECT state FROM retention_run WHERE id=$1',[id])).rows[0]?.state).toBe('PREVIEW');
   expect((await c.query<{auto_delete_enabled:boolean}>('SELECT auto_delete_enabled FROM retention_policy')).rows[0]?.auto_delete_enabled).toBe(false);
  }finally{await c.query('ROLLBACK');c.release();}
 });
 it('exports only safe identifiers and actions for post-cutover manual back-entry',async()=>{
  const id=randomUUID(),from=new Date(Date.now()-1000);
  await h.db.insertInto('audit_event').values({id,actor_id:'00000000-0000-4000-8000-000000000001',action:'synthetic.cutover',entity_type:'synthetic',entity_id:id,before_after:{privateReason:'SYNTHETIC-PRIVATE-REASON'},request_id:randomUUID()}).execute();
  const result=await cutoverChanges(h.pool,from,new Date(Date.now()+1000));expect(result.records).toContainEqual(expect.objectContaining({id,action:'synthetic.cutover',recordType:'audit'}));expect(JSON.stringify(result)).not.toContain('SYNTHETIC-PRIVATE-REASON');expect(result.requiresManualReentry).toBe(true);
 });

});
