import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { PoolClient } from 'pg';
import { afterAll, expect, inject, it } from 'vitest';
import { createDatabase } from '../../src/index.js';
const handle=createDatabase(inject('databaseUrl'));
afterAll(()=>handle.destroy());
const hash=()=>randomBytes(32).toString('hex');
async function isolated(body:(client:PoolClient)=>Promise<void>){
 const client=await handle.pool.connect();
 try{await client.query('BEGIN');await body(client);}finally{await client.query('ROLLBACK');client.release();}
}
async function employee(client:PoolClient){const id=randomUUID();await client.query("INSERT INTO staff(id,name) VALUES($1,'Synthetic invitation expiry')",[id]);return id;}
async function insert(client:PoolClient,staff:string,seconds:number,revoked=false){
 const id=randomUUID();
 await client.query("WITH stamp AS (SELECT clock_timestamp() AS at) INSERT INTO invitation(id,staff_id,created_by,code_hmac,created_at,expires_at,revoked_at) SELECT $1,$2,$2,$3,at,at+($4::int*interval '1 second'),CASE WHEN $5 THEN at END FROM stamp",[id,staff,hash(),seconds,revoked]);
 return id;
}
it.each([599,601,86400])('HK-02: PostgreSQL rejects a newly issued %s-second invitation, including a pre-revoked insert',async seconds=>isolated(async client=>{
 const staff=await employee(client);
 for(const revoked of [false,true]){
  await client.query('SAVEPOINT invalid');
  await expect(insert(client,staff,seconds,revoked)).rejects.toMatchObject({code:'23514'});
  await client.query('ROLLBACK TO SAVEPOINT invalid');
 }
}));
it('HK-02 INV-F: PostgreSQL accepts exactly ten minutes and forbids extending the original expiry',async()=>isolated(async client=>{
 const staff=await employee(client),id=await insert(client,staff,600);
 const row=(await client.query<{seconds:string}>('SELECT extract(epoch FROM expires_at-created_at)::text AS seconds FROM invitation WHERE id=$1',[id])).rows[0]!;
 expect(Number(row.seconds)).toBe(600);
 await expect(client.query("UPDATE invitation SET expires_at=expires_at+interval '1 second' WHERE id=$1",[id])).rejects.toThrow('WECHAT_INVITATION_IMMUTABLE');
}));
it('HK-02 INV-F OPS-01: upgrade revokes old pending invitations without rewriting consumed history or original expiry',async()=>isolated(async client=>{
 // Reconstruct the pre-0015 schema inside this rolled-back TEST transaction.
 await client.query('ALTER TABLE invitation DROP CONSTRAINT invitation_active_ten_minutes');
 await client.query('DROP TRIGGER invitation_insert_lifetime ON invitation');
 const staff=await employee(client),binding=randomUUID();
 await client.query('INSERT INTO wechat_binding(id,staff_id,openid_hmac) VALUES($1,$2,$3)',[binding,staff,hash()]);
 const pending=await insert(client,staff,86400),revoked=await insert(client,staff,86400,true),short=await insert(client,staff,600),consumed=randomUUID(),expired=randomUUID();
 await client.query("INSERT INTO invitation(id,staff_id,created_by,code_hmac,created_at,expires_at,consumed_at,consumed_binding_id) VALUES($1,$2,$2,$3,'2020-01-01T00:00Z','2020-01-02T00:00Z','2020-01-01T00:05Z',$4)",[consumed,staff,hash(),binding]);
 await client.query("INSERT INTO invitation(id,staff_id,created_by,code_hmac,created_at,expires_at) VALUES($1,$2,$2,$3,'2020-01-01T00:00Z','2020-01-02T00:00Z')",[expired,staff,hash()]);
 const ids=[pending,revoked,short,consumed,expired];
 const before=(await client.query('SELECT * FROM invitation WHERE id=ANY($1::uuid[]) ORDER BY id',[ids])).rows;
 await client.query('SET CONSTRAINTS ALL IMMEDIATE');await client.query('SET CONSTRAINTS ALL DEFERRED');
 await client.query(await readFile(new URL('../../migrations/0015_invitation_ten_minutes.sql',import.meta.url),'utf8'));
 await client.query('SET CONSTRAINTS ALL IMMEDIATE');
 const after=(await client.query('SELECT * FROM invitation WHERE id=ANY($1::uuid[]) ORDER BY id',[ids])).rows;
 for(const row of before){
  const current=after.find(value=>value.id===row.id);
  expect(current).toEqual({...row,revoked_at:[pending,expired].includes(row.id)?expect.any(Date):row.revoked_at});
 }
 const audit=(await client.query("SELECT entity_id,actor_id,before_after FROM audit_event WHERE action='wechat.invitation.policy_revoked' AND entity_id=ANY($1::text[]) ORDER BY entity_id",[ids])).rows;
 expect(audit.map(row=>row.entity_id).sort()).toEqual([pending,expired].sort());
 expect(audit.every(row=>row.actor_id===null&&row.before_after.after.reason==='INVITATION_LIFETIME_CHANGED')).toBe(true);
 expect(JSON.stringify(audit)).not.toContain(before[0]!.code_hmac);
 await client.query('SAVEPOINT revive');
 await expect(client.query('UPDATE invitation SET revoked_at=NULL WHERE id=$1',[pending])).rejects.toThrow('WECHAT_INVITATION_IMMUTABLE');
 await client.query('ROLLBACK TO SAVEPOINT revive');
 await expect(insert(client,staff,86400)).rejects.toMatchObject({code:'23514'});
}));
