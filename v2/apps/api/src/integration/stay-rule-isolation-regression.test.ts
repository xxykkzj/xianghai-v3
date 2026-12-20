import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { beforeAll,afterAll,expect,inject,it } from 'vitest';
import { createRuntime } from '../runtime.js';
import { runStayRules } from '../stay-rules.js';
import { handle,fixture,current } from './stay-test-fixtures.js';
let runtime:Awaited<ReturnType<typeof createRuntime>>;
beforeAll(async()=>{runtime=await createRuntime({connectionString:inject('databaseUrl'),origin:'http://127.0.0.1:5173',secureCookies:false,outboxQueue:`r1-isolation-${randomUUID()}`});});afterAll(async()=>runtime?.close());
it('STAY-07 OPS-06 M3-R1: one poisoned first reservation does not starve the next due reservation',async()=>{
 await handle.db.updateTable('stay_settings').set({no_show_enabled:true,no_show_local_time:'22:00'}).where('singleton','=',true).execute();
 const items=[await fixture(),await fixture()].sort((a,b)=>a.id.localeCompare(b.id)),bad=items[0]!,good=items[1]!;
 await sql.raw(`CREATE FUNCTION m3_isolation_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.room_stay_id='${bad.stay}' THEN RAISE EXCEPTION 'SYNTHETIC_PRIVATE_FAILURE'; END IF; RETURN NEW; END $$; CREATE TRIGGER m3_isolation_fault BEFORE INSERT ON stay_event FOR EACH ROW EXECUTE FUNCTION m3_isolation_fault()`).execute(handle.db);
 try{await expect(runStayRules(runtime,new Date('2099-06-01T14:00:00Z'),[bad.id,good.id])).resolves.toMatchObject({failed:1,completed:1});expect((await current(good.id)).stays[0]!.status).toBe('NO_SHOW');expect((await current(bad.id)).stays[0]!.status).toBe('RESERVED');}
 finally{await sql.raw('DROP TRIGGER m3_isolation_fault ON stay_event; DROP FUNCTION m3_isolation_fault()').execute(handle.db);await runStayRules(runtime,new Date('2099-06-01T14:01:00Z'),[bad.id]);}
});
it('STAY-07 OPS-06 M3-R2: not-yet-due future stays are excluded before room locks',async()=>{
 const future=await fixture(false,'PERSON','NONE','[2099-07-01,2099-07-04)');
 const summary=await runStayRules(runtime,new Date('2099-06-01T14:00:00Z'),[future.id]);
 expect(summary).toEqual({scanned:0,completed:0,staleSkipped:0,failed:0,recordingFailed:0});expect((await current(future.id)).stays[0]!.status).toBe('RESERVED');
});
