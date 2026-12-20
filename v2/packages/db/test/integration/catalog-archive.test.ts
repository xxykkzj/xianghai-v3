import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, inject, it } from 'vitest';
import type { PoolClient } from 'pg';
import { createDatabase } from '../../src/index.js';

const handle = createDatabase(inject('databaseUrl'));
afterAll(() => handle.destroy());
const kinds = ['building', 'floor', 'room_type', 'room'] as const;
type Kind = typeof kinds[number];
interface CatalogCase { kind: Kind; name: string; oldId: string; building: string; floor: string }
async function insert(client: PoolClient, value: CatalogCase, id: string) {
  if (value.kind === 'building') return client.query('INSERT INTO building(id,name) VALUES($1,$2)', [id, value.name]);
  if (value.kind === 'floor') return client.query('INSERT INTO floor(id,building_id,name) VALUES($1,$2,$3)', [id, value.building, value.name]);
  if (value.kind === 'room_type') return client.query("INSERT INTO room_type(id,name,default_bed_count,gender_policy) VALUES($1,$2,1,'ANY')", [id, value.name]);
  return client.query("INSERT INTO room(id,building_id,floor_id,number,kind) VALUES($1,$2,$3,$4,'UTILITY')", [id, value.building, value.floor, value.name]);
}
async function fixture(client: PoolClient, kind: Kind): Promise<CatalogCase> {
  const value = { kind, name: `合成归档${randomUUID().slice(0, 8)}`, oldId: randomUUID(), building: randomUUID(), floor: randomUUID() };
  if (kind === 'floor' || kind === 'room') await client.query("INSERT INTO building(id,name) VALUES($1,$2)", [value.building, syntheticLabel(value.building)]);
  if (kind === 'room') await client.query("INSERT INTO floor(id,building_id,name) VALUES($1,$2,$3)", [value.floor, value.building, syntheticLabel(value.floor)]);
  await insert(client, value, value.oldId);
  await client.query(`UPDATE ${kind} SET archived_at=now() WHERE id=$1`, [value.oldId]);
  return value;
}
async function isolated(body: (client: PoolClient) => Promise<void>) {
  const client = await handle.pool.connect();
  try { await client.query('BEGIN'); await body(client); }
  finally { await client.query('ROLLBACK'); client.release(); }
}

describe('INV-01 R1 archived catalog names can be reused without reusing identity', () => {
  it.each(kinds)('INV-01 R1 %s keeps archived rows while a new UUID reuses its name', async (kind) => isolated(async (client) => {
    const value = await fixture(client, kind), newId = randomUUID();
    await insert(client, value, newId);
    await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    const rows = await client.query<{ id: string; archived_at: Date | null }>(`SELECT id,archived_at FROM ${kind} WHERE id=ANY($1::uuid[])`, [[value.oldId, newId]]);
    expect(rows.rowCount).toBe(2);
    expect(rows.rows.find((row) => row.id === value.oldId)?.archived_at).toBeInstanceOf(Date);
    expect(rows.rows.find((row) => row.id === newId)?.archived_at).toBeNull();
    await expect(client.query(`UPDATE ${kind} SET archived_at=NULL WHERE id=$1`, [value.oldId])).rejects.toMatchObject({ code: '23505' });
  }));

  it.each(kinds)('INV-01 R1 five independent connections create only one active %s with the archived name', async (kind) => {
    const setup = await handle.pool.connect(); let value: CatalogCase;
    try { await setup.query('BEGIN'); value = await fixture(setup, kind); await setup.query('COMMIT'); }
    finally { setup.release(); }
    const clients = await Promise.all(Array.from({ length: 5 }, () => handle.pool.connect()));
    try {
      expect(new Set((await Promise.all(clients.map((client) => client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')))).map((result) => result.rows[0]?.pid)).size).toBe(5);
      await Promise.all(clients.map((client) => client.query('BEGIN')));
      const ids = clients.map(() => randomUUID());
      const outcomes = await Promise.all(clients.map(async (client, index) => {
        try { await insert(client, value, ids[index]!); await client.query('COMMIT'); return 'created'; }
        catch (error) { await client.query('ROLLBACK'); if (typeof error === 'object' && error !== null && 'code' in error) return error.code; throw error; }
      }));
      expect(outcomes.filter((outcome) => outcome === 'created')).toHaveLength(1);
      expect(outcomes.filter((outcome) => outcome === '23505')).toHaveLength(4);
      const rows = await clients[0]!.query<{ id: string; archived_at: Date | null }>(`SELECT id,archived_at FROM ${kind} WHERE id=ANY($1::uuid[])`, [[value.oldId, ...ids]]);
      expect(rows.rows.filter((row) => row.archived_at === null)).toHaveLength(1);
      expect(rows.rows.find((row) => row.id === value.oldId)?.archived_at).toBeInstanceOf(Date);
    } finally { for (const client of clients) client.release(); }
  });

  it('INV-F R1 old bed and closure references stay on the archived room UUID', async () => isolated(async (client) => {
    const value = await fixture(client, 'room'), closure = randomUUID(), fresh = randomUUID(), bed = randomUUID();
    await client.query("INSERT INTO bed(id,room_id,label,active) VALUES($1,$2,'退役历史床',false)", [bed, value.oldId]);
    await client.query("INSERT INTO room_closure(id,room_id,during,type,reason,active,cancelled_at,cancel_reason) VALUES($1,$2,'[2099-01-01,2099-01-02)','OTHER','合成历史',false,now(),'合成已取消')", [closure, value.oldId]);
    await insert(client, value, fresh);
    await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    expect((await client.query<{ room_id: string }>('SELECT room_id FROM room_closure WHERE id=$1', [closure])).rows[0]?.room_id).toBe(value.oldId);
    expect((await client.query('SELECT id FROM room_closure WHERE room_id=$1', [fresh])).rowCount).toBe(0);
    expect((await client.query<{ room_id: string }>('SELECT room_id FROM bed WHERE id=$1', [bed])).rows[0]?.room_id).toBe(value.oldId);
    expect((await client.query('SELECT id FROM bed WHERE room_id=$1', [fresh])).rowCount).toBe(0);
    expect(fresh).not.toBe(value.oldId);
  }));
});
