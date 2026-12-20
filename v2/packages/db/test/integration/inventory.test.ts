import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { afterAll, describe, expect, inject, it } from 'vitest';
import type { PoolClient } from 'pg';
import { createDatabase } from '../../src/index.js';

const handle = createDatabase(inject('databaseUrl'));
afterAll(async () => { await handle.destroy(); });
async function fixture(client: PoolClient) {
  const building = randomUUID(), floor = randomUUID(), type = randomUUID(), room = randomUUID(), bed = randomUUID();
  await client.query('INSERT INTO building(id,name) VALUES($1,$2)', [building, building]);
  await client.query('INSERT INTO floor(id,building_id,name) VALUES($1,$2,$3)', [floor, building, floor]);
  await client.query("INSERT INTO room_type(id,name,default_bed_count,gender_policy) VALUES($1,$2,1,'ANY')", [type, type]);
  await client.query("INSERT INTO room(id,building_id,floor_id,room_type_id,number,kind) VALUES($1,$2,$3,$4,'101','GUEST')", [room, building, floor, type]);
  await client.query("INSERT INTO bed(id,room_id,label) VALUES($1,$2,'1号床')", [bed, room]);
  return { building, floor, type, room, bed };
}
async function isolated(body: (client: PoolClient) => Promise<void>) {
  const client = await handle.pool.connect();
  try { await client.query('BEGIN'); await body(client); }
  finally { await client.query('ROLLBACK'); client.release(); }
}

describe('INV-01 INV-02 INV-03 inventory SQL protection', () => {
  it('INV-01 rejects a duplicate building room number even on another floor', async () => {
    await isolated(async (client) => {
      const f = await fixture(client), floor = randomUUID();
      await client.query('INSERT INTO floor(id,building_id,name) VALUES($1,$2,$3)', [floor, f.building, floor]);
      await expect(client.query("INSERT INTO room(id,building_id,floor_id,number,kind) VALUES($1,$2,$3,'101','UTILITY')", [randomUUID(), f.building, floor])).rejects.toMatchObject({ code: '23505' });
    });
  });
  it('INV-01 prevents a room from borrowing a floor belonging to another building', async () => {
    await isolated(async (client) => {
      const f = await fixture(client), building = randomUUID();
      await client.query('INSERT INTO building(id,name) VALUES($1,$2)', [building, building]);
      await expect(client.query("INSERT INTO room(id,building_id,floor_id,number,kind) VALUES($1,$2,$3,'201','UTILITY')", [randomUUID(), building, f.floor])).rejects.toMatchObject({ code: '23503' });
    });
  });
  it('INV-02 checks GUEST bed capacity at commit so atomic room plus bed creation works', async () => {
    await isolated(async (client) => {
      const f = await fixture(client);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('SET CONSTRAINTS ALL DEFERRED');
      await client.query('UPDATE bed SET active=false WHERE id=$1', [f.bed]);
      await expect(client.query('SET CONSTRAINTS ALL IMMEDIATE')).rejects.toThrow('GUEST_REQUIRES_ACTIVE_BED');
    });
  });
  it('INV-02 forbids active UTILITY beds and checks the room side of kind changes', async () => {
    await isolated(async (client) => {
      const f = await fixture(client);
      await client.query("UPDATE room SET kind='UTILITY',room_type_id=NULL WHERE id=$1", [f.room]);
      await expect(client.query('SET CONSTRAINTS ALL IMMEDIATE')).rejects.toThrow('UTILITY_CANNOT_HAVE_ACTIVE_BEDS');
    });
    await isolated(async (client) => {
      const f = await fixture(client), utility = randomUUID();
      await client.query("INSERT INTO room(id,building_id,floor_id,number,kind) VALUES($1,$2,$3,'布草','UTILITY')", [utility, f.building, f.floor]);
      await client.query("INSERT INTO bed(id,room_id,label,active) VALUES($1,$2,'活动床',true)", [randomUUID(), utility]);
      await expect(client.query('SET CONSTRAINTS ALL IMMEDIATE')).rejects.toThrow('UTILITY_CANNOT_HAVE_ACTIVE_BEDS');
    });
  });
  it('INV-02 preserves retired bed identity when converting a room into UTILITY', async () => {
    await isolated(async (client) => {
      const f = await fixture(client);
      await client.query('UPDATE bed SET active=false WHERE id=$1', [f.bed]);
      await client.query("UPDATE room SET kind='UTILITY',room_type_id=NULL WHERE id=$1", [f.room]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      expect((await client.query('SELECT id FROM bed WHERE id=$1 AND NOT active', [f.bed])).rowCount).toBe(1);
    });
  });
  it('INV-02 allows retired bed labels to be reused while rejecting duplicate active labels', async () => {
    await isolated(async (client) => {
      const f = await fixture(client);
      await client.query('UPDATE bed SET active=false WHERE id=$1', [f.bed]);
      await client.query("INSERT INTO bed(id,room_id,label) VALUES($1,$2,'1号床')", [randomUUID(), f.room]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await expect(client.query("INSERT INTO bed(id,room_id,label) VALUES($1,$2,'1号床')", [randomUUID(), f.room])).rejects.toMatchObject({ code: '23505' });
    });
  });
  it('INV-01 rejects partial or overflowing map coordinates', async () => {
    await isolated(async (client) => {
      const f = await fixture(client);
      await expect(client.query('UPDATE room SET map_x=0.5 WHERE id=$1', [f.room])).rejects.toMatchObject({ code: '23514' });
    });
    await isolated(async (client) => {
      const f = await fixture(client);
      await expect(client.query('UPDATE room SET map_x=0.8,map_y=0.1,map_width=0.3,map_height=0.1 WHERE id=$1', [f.room])).rejects.toMatchObject({ code: '23514' });
    });
  });
  it.each(['empty', '[2026-10-01,)', '(,2026-10-03)', '[2026-10-01,infinity)', '[-infinity,2026-10-03)'])('INV-D INV-03 rejects non-finite or empty closure %s', async (during) => {
    await isolated(async (client) => {
      const f = await fixture(client);
      await expect(client.query("INSERT INTO room_closure(id,room_id,during,type,reason) VALUES($1,$2,$3,'MAINTENANCE','合成维修')", [randomUUID(), f.room, during])).rejects.toMatchObject({ code: '23514' });
    });
  });
  it('INV-D INV-03 accepts adjacent closures without treating checkout date as occupied', async () => {
    await isolated(async (client) => {
      const f = await fixture(client);
      await client.query("INSERT INTO room_closure(id,room_id,during,type,reason) VALUES($1,$2,'[2026-10-01,2026-10-03)','MAINTENANCE','合成维修'),($3,$2,'[2026-10-03,2026-10-05)','OTHER','合成演练')", [randomUUID(), f.room, randomUUID()]);
      const result = await client.query<{ closed: number }>("SELECT count(*)::int AS closed FROM room_closure WHERE room_id=$1 AND during @> DATE '2026-10-03'", [f.room]);
      expect(result.rows[0]?.closed).toBe(1);
    });
  });
  it('INV-01 stores only bounded PNG bytes with a matching digest', async () => {
    const data = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001', 'hex');
    await isolated(async (client) => {
      await expect(client.query("INSERT INTO plan_asset(id,data,digest,content_type,width,height) VALUES($1,$2,$3,'image/png',1,1)", [randomUUID(), data, '0'.repeat(64)])).rejects.toMatchObject({ code: '23514' });
    });
    await isolated(async (client) => {
      await client.query("INSERT INTO plan_asset(id,data,digest,content_type,width,height) VALUES($1,$2,$3,'image/png',1,1)", [randomUUID(), data, createHash('sha256').update(data).digest('hex')]);
    });
  });
});
