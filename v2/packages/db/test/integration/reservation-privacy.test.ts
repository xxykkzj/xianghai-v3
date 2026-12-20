import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, inject, it } from 'vitest';
import type { PoolClient } from 'pg';
import { createDatabase } from '../../src/index.js';

const handle = createDatabase(inject('databaseUrl'));
afterAll(() => handle.destroy());
const envelope = { algorithm: 'AES-256-GCM', keyVersion: 'synthetic-v1', nonce: 'A'.repeat(16), ciphertext: 'YWJj', tag: 'B'.repeat(22) };
const actor = '00000000-0000-4000-8000-000000000001';
async function isolated(body: (client: PoolClient) => Promise<void>) {
  const client = await handle.pool.connect();
  try { await client.query('BEGIN'); await body(client); }
  finally { await client.query('ROLLBACK'); client.release(); }
}
async function identity(client: PoolClient, value: unknown = envelope, masked = '[已隐藏]', hmac = 'H'.repeat(43)) {
  const id = randomUUID();
  await client.query("INSERT INTO person(id,name) VALUES($1,'合成证件住客')", [id]);
  await client.query("INSERT INTO person_identity(person_id,doc_type,number_encrypted,number_hmac,masked) VALUES($1,'PASSPORT',$2,$3,$4)", [id, JSON.stringify(value), hmac, masked]);
  return id;
}

describe('INV-K RES-01 protected PostgreSQL document and draft boundaries', () => {
  it('accepts the explicit hidden marker for short synthetic passport numbers', async () => isolated(async (client) => {
    await identity(client);
  }));
  it.each([
    ['plaintext', 'E00000001'], ['plaintext object', { number: 'E00000001' }],
    ['extra plaintext field', { ...envelope, number: 'E00000001' }], ['null', null],
    ['numeric nonce', { ...envelope, nonce: 1234567890123456 }],
    ['numeric ciphertext', { ...envelope, ciphertext: 12345 }],
    ['numeric key version', { ...envelope, keyVersion: 12345 }],
    ['missing authentication tag', { ...envelope, tag: undefined }],
  ])('rejects document envelope %s through direct SQL', async (_name, value) => isolated(async (client) => {
    await expect(identity(client, value)).rejects.toMatchObject({ code: '23514' });
  }));
  it('rejects a plaintext document in the masked column', async () => isolated(async (client) => {
    await expect(identity(client, envelope, 'E00000001')).rejects.toMatchObject({ code: '23514' });
  }));
  it('rejects duplicate identity HMAC while allowing masked strings to repeat', async () => isolated(async (client) => {
    await identity(client); await expect(identity(client)).rejects.toMatchObject({ code: '23505' });
  }));
  it('bounds identity ciphertext separately from the large protected draft envelope', async () => isolated(async (client) => {
    await expect(identity(client, { ...envelope, ciphertext: 'C'.repeat(4096) })).rejects.toMatchObject({ code: '23514' });
  }));
  it('accepts a two MiB plaintext-sized draft after base64 encoding', async () => isolated(async (client) => {
    const protectedDraft = { ...envelope, ciphertext: 'C'.repeat(Math.ceil(2 * 1024 * 1024 * 4 / 3)) };
    await client.query('INSERT INTO reservation_draft(id,actor_id,payload_encrypted) VALUES($1,$2,$3)', [randomUUID(), actor, JSON.stringify(protectedDraft)]);
  }));
  it('rejects an over-limit draft envelope', async () => isolated(async (client) => {
    await expect(client.query('INSERT INTO reservation_draft(id,actor_id,payload_encrypted) VALUES($1,$2,$3)', [randomUUID(), actor, JSON.stringify({ ...envelope, ciphertext: 'C'.repeat(3 * 1024 * 1024) })])).rejects.toMatchObject({ code: '23514' });
  }));
  it('accepts consumed drafts and editing drafts but rejects a base version without an order', async () => isolated(async (client) => {
    const order = randomUUID();
    await client.query("INSERT INTO reservation(id,reference,source,mode,during) VALUES($1::uuid,$1::text,'FRONT_DESK','PERSON','[2099-01-01,2099-01-03)')", [order]);
    for (const staff of [actor, '00000000-0000-4000-8000-000000000002']) {
      await client.query('INSERT INTO reservation_draft(id,actor_id,payload_encrypted,reservation_id,reservation_version) VALUES($1,$2,$3,$4,1)', [randomUUID(), staff, JSON.stringify(envelope), order]);
    }
    await client.query('INSERT INTO reservation_draft(id,actor_id,payload_encrypted,reservation_id) VALUES($1,$2,$3,$4)', [randomUUID(), actor, JSON.stringify(envelope), order]);
    await expect(client.query('INSERT INTO reservation_draft(id,actor_id,payload_encrypted,reservation_version) VALUES($1,$2,$3,1)', [randomUUID(), actor, JSON.stringify(envelope)])).rejects.toMatchObject({ code: '23514' });
  }));
  it('requires a non-null reason for a blacklist override rather than passing SQL UNKNOWN', async () => isolated(async (client) => {
    const order = randomUUID(), person = randomUUID();
    await client.query("INSERT INTO reservation(id,reference,source,mode,during) VALUES($1::uuid,$1::text,'FRONT_DESK','PERSON','[2099-01-01,2099-01-03)')", [order]);
    await client.query("INSERT INTO person(id,name) VALUES($1,'合成受限住客')", [person]);
    await expect(client.query("INSERT INTO reservation_member(id,reservation_id,person_id,name_snapshot,during,blacklist_override_by) VALUES($1,$2,$3,'合成受限住客','[2099-01-01,2099-01-03)',$4)", [randomUUID(), order, person, actor])).rejects.toMatchObject({ code: '23514' });
  }));
});
