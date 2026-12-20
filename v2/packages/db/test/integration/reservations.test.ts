import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, inject, it } from 'vitest';
import type { PoolClient } from 'pg';
import { createDatabase } from '../../src/index.js';

const handle = createDatabase(inject('databaseUrl'));
afterAll(() => handle.destroy());
const dates = '[2099-01-01,2099-01-03)';
async function isolated(body: (client: PoolClient) => Promise<void>) {
  const client = await handle.pool.connect();
  try { await client.query('BEGIN'); await body(client); }
  finally { await client.query('ROLLBACK'); client.release(); }
}
async function catalog(client: PoolClient, count = 2) {
  const building = randomUUID(), floor = randomUUID(), type = randomUUID(), room = randomUUID();
  const beds = Array.from({ length: count }, () => randomUUID());
  await client.query("INSERT INTO building(id,name,key_mode) VALUES($1::uuid,$2,'NONE')", [building, syntheticLabel(building)]);
  await client.query("INSERT INTO floor(id,building_id,name) VALUES($1::uuid,$2,$3)", [floor, building, syntheticLabel(floor)]);
  await client.query("INSERT INTO room_type(id,name,default_bed_count,gender_policy) VALUES($1::uuid,$3,$2,'ANY')", [type, count, syntheticLabel(type)]);
  await client.query("INSERT INTO room(id,building_id,floor_id,room_type_id,number,kind) VALUES($1::uuid,$2,$3,$4,$5,'GUEST')", [room, building, floor, type, syntheticLabel(room)]);
  for (const [i, bed] of beds.entries()) await client.query('INSERT INTO bed(id,room_id,label) VALUES($1,$2,$3)', [bed, room, `合成${i + 1}号床`]);
  return { building, floor, type, room, beds };
}
async function reservation(client: PoolClient, mode: 'PERSON' | 'ROOM_BLOCK' = 'PERSON', during = dates) {
  const id = randomUUID();
  await client.query("INSERT INTO reservation(id,reference,source,mode,during) VALUES($1::uuid,$1::text,'FRONT_DESK',$2,$3)", [id, mode, during]);
  return id;
}
async function person(client: PoolClient, reservationId: string, gender = 'MALE', during = dates) {
  const id = randomUUID(), member = randomUUID();
  await client.query("INSERT INTO person(id,name,gender) VALUES($1,'合成住客',$2)", [id, gender]);
  await client.query('INSERT INTO reservation_member(id,reservation_id,person_id,during,name_snapshot,gender_snapshot) SELECT $1,$2,$3,$4,name,gender FROM person WHERE id=$3', [member, reservationId, id, during]);
  return { id, member };
}
async function block(client: PoolClient, f: Awaited<ReturnType<typeof catalog>>, during = dates, gender = 'MALE', reservationId?: string) {
  const reservationIdValue = reservationId ?? await reservation(client, 'ROOM_BLOCK', during);
  const stay = randomUUID();
  await client.query("INSERT INTO room_stay(id,reservation_id,room_id,during,exclusive,gender_key) VALUES($1,$2,$3,$4,true,$5)", [stay, reservationIdValue, f.room, during, gender]);
  for (const bed of f.beds) await client.query('INSERT INTO bed_hold(id,room_stay_id,room_id,bed_id,during,active) VALUES($1,$2,$3,$4,$5,true)', [randomUUID(), stay, f.room, bed, during]);
  return { stay, reservation: reservationIdValue };
}
async function shared(client: PoolClient, f: Awaited<ReturnType<typeof catalog>>, bed: string, personId?: string, during = dates, gender = 'MALE') {
  const order = await reservation(client, 'PERSON', during), stay = randomUUID(), occupant = randomUUID();
  let member: string;
  if (personId) { member = randomUUID(); await client.query('INSERT INTO reservation_member(id,reservation_id,person_id,during,name_snapshot,gender_snapshot) SELECT $1,$2,$3,$4,name,gender FROM person WHERE id=$3', [member, order, personId, during]); }
  else { const p = await person(client, order, gender, during); personId = p.id; member = p.member; }
  await client.query('INSERT INTO room_stay(id,reservation_id,room_id,during,exclusive,gender_key) VALUES($1,$2,$3,$4,false,$5)', [stay, order, f.room, during, gender]);
  await client.query('INSERT INTO room_stay_occupant(id,room_stay_id,reservation_id,member_id,person_id,room_id,bed_id,during) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [occupant, stay, order, member, personId, f.room, bed, during]);
  await client.query('INSERT INTO bed_hold(id,room_stay_id,room_id,bed_id,occupant_id,during,active) VALUES($1,$2,$3,$4,$5,$6,true)', [randomUUID(), stay, f.room, bed, occupant, during]);
  await client.query('INSERT INTO person_hold(id,occupant_id,person_id,during,active) VALUES($1,$2,$3,$4,true)', [randomUUID(), occupant, personId, during]);
  return { stay, occupant, person: personId, member, reservation: order };
}
async function validate(client: PoolClient) { await client.query('SET CONSTRAINTS ALL IMMEDIATE'); await client.query('SET CONSTRAINTS ALL DEFERRED'); }

describe('INV-A/B/C/D/F M2 direct PostgreSQL occupancy constraints', () => {
  it('INV-A defers full ROOM_BLOCK coverage until all bed holds exist', async () => isolated(async (client) => {
    const f = await catalog(client); await block(client, f); await validate(client);
  }));
  it('INV-A refuses a missing exclusive hold and checks DELETE side', async () => isolated(async (client) => {
    const f = await catalog(client); const s = await block(client, f); await validate(client);
    await client.query('DELETE FROM bed_hold WHERE room_stay_id=$1 AND bed_id=$2', [s.stay, f.beds[0]]);
    await expect(validate(client)).rejects.toThrow('EXCLUSIVE_BED_COVERAGE');
  }));
  it('INV-A rejects adding a bed without expanding an active block', async () => isolated(async (client) => {
    const f = await catalog(client); await block(client, f); await validate(client);
    await client.query("INSERT INTO bed(id,room_id,label) VALUES($1,$2,'新床')", [randomUUID(), f.room]);
    await expect(validate(client)).rejects.toThrow('EXCLUSIVE_BED_COVERAGE');
  }));
  it('INV-A accepts adding a bed and its block holds in one transaction', async () => isolated(async (client) => {
    const f = await catalog(client); const s = await block(client, f); await validate(client); const bed = randomUUID();
    await client.query("INSERT INTO bed(id,room_id,label) VALUES($1,$2,'新床')", [bed, f.room]);
    await client.query('INSERT INTO bed_hold(id,room_stay_id,room_id,bed_id,during,active) VALUES($1,$2,$3,$4,$5,true)', [randomUUID(), s.stay, f.room, bed, dates]);
    await validate(client);
  }));
  it('INV-A/C accepts same gender sharing distinct beds and rejects another person on one held bed', async () => isolated(async (client) => {
    const f = await catalog(client); await shared(client, f, f.beds[0]!); await shared(client, f, f.beds[1]!); await validate(client);
    await expect(shared(client, f, f.beds[0]!)).rejects.toMatchObject({ code: '23P01' });
  }));
  it('INV-B rejects different genders even on distinct beds', async () => isolated(async (client) => {
    const f = await catalog(client); await shared(client, f, f.beds[0]!); await validate(client);
    await expect(shared(client, f, f.beds[1]!, undefined, dates, 'FEMALE')).rejects.toMatchObject({ code: '23P01' });
  }));
  it('INV-C rejects one stable person in two different orders and rooms', async () => isolated(async (client) => {
    const f = await catalog(client), other = await catalog(client); const first = await shared(client, f, f.beds[0]!); await validate(client);
    await expect(shared(client, other, other.beds[0]!, first.person)).rejects.toMatchObject({ code: '23P01' });
  }));
  it('C2 accepts ROOM_BLOCK roster overlap without making person holds', async () => isolated(async (client) => {
    const f = await catalog(client); const first = await shared(client, f, f.beds[0]!);
    for (let i = 0; i < 2; i++) { const id = await reservation(client, 'ROOM_BLOCK'); await client.query('INSERT INTO reservation_member(id,reservation_id,person_id,during,name_snapshot,gender_snapshot) SELECT $1,$2,$3,$4,name,gender FROM person WHERE id=$3', [randomUUID(), id, first.person, dates]); }
    await validate(client);
    expect((await client.query('SELECT id FROM person_hold WHERE person_id=$1', [first.person])).rowCount).toBe(1);
  }));
  it('INV-D permits adjacent reservations while retaining finite dates', async () => isolated(async (client) => {
    const f = await catalog(client); await block(client, f); await block(client, f, '[2099-01-03,2099-01-05)'); await validate(client);
  }));
  it.each(['empty', '[2099-01-01,)', '(,2099-01-03)', '[2099-01-01,infinity)'])('INV-D rejects active invalid range %s', async (during) => isolated(async (client) => {
    const f = await catalog(client);
    await expect(block(client, f, during)).rejects.toMatchObject({ code: '23514' });
  }));
  it('INV-A checks parent status changes cannot strand active holds', async () => isolated(async (client) => {
    const f = await catalog(client); const s = await block(client, f); await validate(client);
    await client.query("UPDATE room_stay SET status='UNUSED',release_kind='UNUSED',release_reason='合成未使用' WHERE id=$1", [s.stay]);
    await expect(validate(client)).rejects.toThrow('HOLD_STATE_MISMATCH');
  }));
  it('INV-B rejects room type policy edits conflicting with stays', async () => isolated(async (client) => {
    const f = await catalog(client); await block(client, f); await validate(client);
    await client.query("UPDATE room_type SET gender_policy='FEMALE' WHERE id=$1", [f.type]);
    await expect(validate(client)).rejects.toThrow('ROOM_GENDER_CONFLICT');
  }));
  it('INV-A checks bed retirement side and does not allow a held bed to disappear', async () => isolated(async (client) => {
    const f = await catalog(client); await shared(client, f, f.beds[0]!); await validate(client);
    await client.query('UPDATE bed SET active=false WHERE id=$1', [f.beds[0]]);
    await expect(validate(client)).rejects.toThrow('INACTIVE_BED_HELD');
  }));
  it('INV-A/INV-03 rejects closure writes conflicting with valid occupancy', async () => isolated(async (client) => {
    const f = await catalog(client); await block(client, f); await validate(client);
    await client.query("INSERT INTO room_closure(id,room_id,during,type,reason) VALUES($1,$2,$3,'OTHER','合成封闭')", [randomUUID(), f.room, dates]);
    await expect(validate(client)).rejects.toThrow('ROOM_CLOSURE_CONFLICT');
  }));
  it('INV-F allows zero-night closed history without making an active hold', async () => isolated(async (client) => {
    const f = await catalog(client), order = await reservation(client, 'ROOM_BLOCK');
    await client.query("INSERT INTO room_stay(id,reservation_id,room_id,during,exclusive,gender_key,status,actual_check_in_at,actual_check_out_at) VALUES($1,$2,$3,'empty',true,'MALE','CHECKED_OUT','2099-01-01T02:00:00Z','2099-01-01T03:00:00Z')", [randomUUID(), order, f.room]);
    await validate(client);
  }));
});

describe('INV-A/C/F both sides of persistent occupancy relationships', () => {
  it.each(['DELETE', 'UPDATE'])('INV-C person hold %s cannot erase or shorten a live occupant claim', async (operation) => isolated(async (client) => {
    const f = await catalog(client), s = await shared(client, f, f.beds[0]!); await validate(client);
    await client.query(operation === 'DELETE' ? 'DELETE FROM person_hold WHERE occupant_id=$1' : "UPDATE person_hold SET during='[2099-01-01,2099-01-02)' WHERE occupant_id=$1", [s.occupant]);
    await expect(validate(client)).rejects.toThrow('PERSON_HOLD_COVERAGE');
  }));
  it('INV-C changing occupant dates also validates the child holds', async () => isolated(async (client) => {
    const f = await catalog(client), s = await shared(client, f, f.beds[0]!); await validate(client);
    await client.query("UPDATE room_stay_occupant SET during='[2099-01-01,2099-01-02)' WHERE id=$1", [s.occupant]);
    await expect(validate(client)).rejects.toThrow('PERSON_HOLD_COVERAGE');
  }));
  it('INV-A changing parent dates cannot leave former exclusive holds', async () => isolated(async (client) => {
    const f = await catalog(client), s = await block(client, f); await validate(client);
    await client.query("UPDATE room_stay SET during='[2099-01-01,2099-01-02)' WHERE id=$1", [s.stay]);
    await expect(validate(client)).rejects.toThrow('EXCLUSIVE_BED_COVERAGE');
  }));
  it('INV-A a shared hold cannot have an unrelated bed or room', async () => isolated(async (client) => {
    const f = await catalog(client), other = await catalog(client), s = await shared(client, f, f.beds[0]!); await validate(client);
    await expect(client.query('UPDATE bed_hold SET bed_id=$2 WHERE occupant_id=$1', [s.occupant, other.beds[0]])).rejects.toMatchObject({ code: '23503' });
  }));
  it('C2 forbids even inactive fictitious occupants on a ROOM_BLOCK order', async () => isolated(async (client) => {
    const f = await catalog(client), s = await block(client, f), member = await person(client, s.reservation); await validate(client);
    await client.query('INSERT INTO room_stay_occupant(id,room_stay_id,reservation_id,member_id,person_id,room_id,bed_id,during,active) VALUES($1,$2,$3,$4,$5,$6,$7,$8,false)', [randomUUID(), s.stay, s.reservation, member.member, member.id, f.room, f.beds[0], dates]);
    await expect(validate(client)).rejects.toThrow('STAY_RESERVATION_MISMATCH');
  }));
  it('INV-B member snapshot edits cannot silently change the gender of allocated history', async () => isolated(async (client) => {
    const f = await catalog(client), s = await shared(client, f, f.beds[0]!); await validate(client);
    await client.query("UPDATE reservation_member SET gender_snapshot='FEMALE' WHERE id=$1", [s.member]);
    await expect(validate(client)).rejects.toThrow('OCCUPANT_MEMBERSHIP_MISMATCH');
  }));
  it('INV-F editing the later person record leaves an old member snapshot intact', async () => isolated(async (client) => {
    const f = await catalog(client), s = await shared(client, f, f.beds[0]!); await validate(client);
    await client.query("UPDATE person SET name='合成新姓名',gender='FEMALE' WHERE id=$1", [s.person]); await validate(client);
    expect((await client.query<{ name_snapshot: string; gender_snapshot: string }>('SELECT name_snapshot,gender_snapshot FROM reservation_member WHERE id=$1', [s.member])).rows[0]).toEqual({ name_snapshot: '合成住客', gender_snapshot: 'MALE' });
  }));
  it('INV-A changing reservation dates checks its active stays', async () => isolated(async (client) => {
    const f = await catalog(client), s = await block(client, f); await validate(client);
    await client.query("UPDATE reservation SET during='[2099-01-01,2099-01-02)' WHERE id=$1", [s.reservation]);
    await expect(validate(client)).rejects.toThrow('STAY_RESERVATION_MISMATCH');
  }));
  it.each(['room', 'floor', 'building', 'room_type'] as const)('INV-A archived %s cannot retain active lodging', async (table) => isolated(async (client) => {
    const f = await catalog(client); await block(client, f); await validate(client);
    const id = table === 'room_type' ? f.type : f[table];
    await client.query(`UPDATE ${table} SET archived_at=now() WHERE id=$1`, [id]);
    await expect(validate(client)).rejects.toThrow('ROOM_NOT_LODGING');
  }));
  it('INV-F deleting a stay cannot erase history after holds are released', async () => isolated(async (client) => {
    const f = await catalog(client), s = await block(client, f); await validate(client);
    await client.query('UPDATE bed_hold SET active=false WHERE room_stay_id=$1', [s.stay]);
    await client.query("UPDATE room_stay SET status='UNUSED' WHERE id=$1", [s.stay]); await validate(client);
    await expect(client.query('DELETE FROM room_stay WHERE id=$1', [s.stay])).rejects.toThrow('STAY_HISTORY_REQUIRED');
  }));
  it('INV-F deleting an occupant and its holds must not rewrite the past', async () => isolated(async (client) => {
    const f = await catalog(client), first = await shared(client, f, f.beds[0]!); await validate(client);
    await client.query('DELETE FROM bed_hold WHERE occupant_id=$1', [first.occupant]);
    await client.query('DELETE FROM person_hold WHERE occupant_id=$1', [first.occupant]);
    await client.query("UPDATE room_stay SET status='UNUSED' WHERE id=$1", [first.stay]);
    await expect(client.query('DELETE FROM room_stay_occupant WHERE id=$1', [first.occupant])).rejects.toThrow('OCCUPANT_HISTORY_REQUIRED');
  }));
  it('INV-F card identity cannot be moved to a different stay in the same room', async () => isolated(async (client) => {
    const f = await catalog(client), first = await block(client, f), second = await block(client, f, '[2099-01-03,2099-01-05)');
    const card = randomUUID();
    await client.query("INSERT INTO key_card(id,room_stay_id,room_id,valid,issue_kind,source) VALUES($1,$2,$3,'[2099-01-01T04:00:00Z,2099-01-03T04:00:00Z)','NEW','MANUAL')", [card, first.stay, f.room]); await validate(client);
    await expect(client.query('UPDATE key_card SET room_stay_id=$2 WHERE id=$1', [card, second.stay])).rejects.toThrow('CARD_IDENTITY_IMMUTABLE');
  }));
  it('INV-F reservation mode cannot rewrite existing inactive ROOM_BLOCK history', async () => isolated(async (client) => {
    const f = await catalog(client), s = await block(client, f);
    await client.query('UPDATE bed_hold SET active=false WHERE room_stay_id=$1', [s.stay]);
    await client.query("UPDATE room_stay SET status='UNUSED' WHERE id=$1", [s.stay]); await validate(client);
    await expect(client.query("UPDATE reservation SET mode='PERSON' WHERE id=$1", [s.reservation])).rejects.toThrow('RESERVATION_MODE_IMMUTABLE');
  }));
});


describe('INV-A/C actual lodging is independent of finite future plans', () => {
  it('INV-03 permits future closure after the planned departure of a currently in-house stay', async () => isolated(async (client) => {
    const f = await catalog(client), s = await block(client, f);
    await client.query("UPDATE room_stay SET status='IN_HOUSE',actual_check_in_at='2099-01-01T04:00:00Z' WHERE id=$1", [s.stay]);
    await client.query("INSERT INTO room_closure(id,room_id,during,type,reason) VALUES($1,$2,'[2099-01-10,2099-01-12)','MAINTENANCE','合成未来维修')", [randomUUID(), f.room]);
    await validate(client);
  }));
  it.each(['bed', 'person'] as const)('INV-A/C planned adjacency does not permit two actual open %s claims', async (dimension) => isolated(async (client) => {
    const f = await catalog(client), other = dimension === 'bed' ? f : await catalog(client);
    const a = await shared(client, f, f.beds[0]!);
    const b = await shared(client, other, other.beds[0]!, dimension === 'person' ? a.person : undefined, '[2099-01-03,2099-01-05)');
    await client.query("UPDATE room_stay SET status='IN_HOUSE',actual_check_in_at='2099-01-01T04:00:00Z' WHERE id=$1", [a.stay]);
    await client.query("UPDATE room_stay_occupant SET actual_check_in_at='2099-01-01T04:00:00Z' WHERE id=$1", [a.occupant]);
    await validate(client);
    await expect(client.query("UPDATE room_stay_occupant SET actual_check_in_at='2099-01-03T04:00:00Z' WHERE id=$1", [b.occupant])).rejects.toMatchObject({ code: '23505', constraint: `occupant_open_${dimension}_idx` });
  }));
});

async function committedCatalog() {
  const client = await handle.pool.connect();
  try { await client.query('BEGIN'); const fixture = await catalog(client); await client.query('COMMIT'); return fixture; }
  catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}
async function clients<T>(count: number, body: (connections: PoolClient[]) => Promise<T>) {
  const connections = await Promise.all(Array.from({ length: count }, () => handle.pool.connect()));
  try {
    await Promise.all(connections.map((client) => client.query("SET statement_timeout='5s'")));
    return await body(connections);
  } finally {
    await Promise.all(connections.map(async (client) => { await client.query('ROLLBACK'); await client.query('RESET statement_timeout'); client.release(); }));
  }
}
async function transaction<T>(client: PoolClient, body: () => Promise<T>) {
  try { await client.query('BEGIN'); const value = await body(); await client.query('COMMIT'); return { ok: true as const, value }; }
  catch (error) { await client.query('ROLLBACK'); return { ok: false as const, error }; }
}
async function lockCatalogRooms(client: PoolClient, rooms: Awaited<ReturnType<typeof catalog>>[]) {
  for (const [table, key] of [['building', 'building'], ['floor', 'floor'], ['room_type', 'type']] as const) {
    await client.query(`SELECT id FROM ${table} WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE`, [[...new Set(rooms.map((room) => room[key]))]]);
  }
  await client.query('SELECT id FROM room WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE', [rooms.map((room) => room.room)]);
}
async function waitBlocked(observer: PoolClient, waiter: PoolClient) {
  // PID was fetched before starting the query that is expected to block.
  const pid = (waiter as PoolClient & { testBackendPid: number }).testBackendPid;
  for (let attempt = 0; attempt < 100; attempt++) {
    const row = (await observer.query<{ blocked: boolean }>('SELECT cardinality(pg_blocking_pids($1))>0 AS blocked', [pid])).rows[0];
    if (row?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Expected concurrent writer to wait on the first transaction');
}
async function markPid(client: PoolClient) {
  const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
  Object.assign(client, { testBackendPid: pid }); return pid;
}

describe('INV-A/B/C concurrency on real independent PostgreSQL connections', () => {
  it('INV-A five concurrent front desks permit exactly one exclusive allocation', async () => {
    const f = await committedCatalog();
    await clients(5, async (connections) => {
      expect(new Set(await Promise.all(connections.map(markPid))).size).toBe(5);
      const results = await Promise.all(connections.map((client) => transaction(client, async () => {
        await lockCatalogRooms(client, [f]); return block(client, f);
      })));
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      const failures = results.filter((result) => !result.ok);
      expect(failures).toHaveLength(4);
      for (const result of failures) expect(result.error).toMatchObject({ code: '23P01', constraint: 'bed_hold_overlap_excl' });
      expect((await connections[0]!.query('SELECT id FROM room_stay WHERE room_id=$1', [f.room])).rowCount).toBe(1);
    });
  });
  it('INV-C five different rooms cannot concurrently claim one person for the same nights', async () => {
    const rooms = await Promise.all(Array.from({ length: 5 }, () => committedCatalog())), personId = randomUUID();
    await handle.pool.query("INSERT INTO person(id,name,gender) VALUES($1,'合成跨单住客','MALE')", [personId]);
    await clients(5, async (connections) => {
      expect(new Set(await Promise.all(connections.map(markPid))).size).toBe(5);
      const existingReservations = (await connections[0]!.query<{ id: string }>('SELECT id FROM reservation')).rows.map((row) => row.id);
      const results = await Promise.all(connections.map((client, index) => transaction(client, async () => {
        const room = rooms[index]!; await lockCatalogRooms(client, [room]);
        return shared(client, room, room.beds[0]!, personId);
      })));
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      const failures = results.filter((result) => !result.ok); expect(failures).toHaveLength(4);
      for (const result of failures) {
        // Concurrent exclusion inserts may abort a loser as a deadlock instead of a constraint conflict.
        if (typeof result.error === 'object' && result.error !== null && 'code' in result.error && result.error.code === '40P01') {
          expect(result.error).toMatchObject({ code: '40P01' });
        } else {
          expect(result.error).toMatchObject({ code: '23P01', constraint: 'person_hold_overlap_excl' });
        }
      }
      const committed = results.find((result) => result.ok);
      if (!committed?.ok) throw new Error('Missing committed person allocation');
      const winner = committed.value, room = rooms[results.indexOf(committed)]!, roomIds = rooms.map((item) => item.room);
      const observer = connections[0]!;
      expect((await observer.query('SELECT id,reference,mode,during::text,status FROM reservation WHERE NOT(id=ANY($1::uuid[]))', [existingReservations])).rows).toEqual([
        { id: winner.reservation, reference: winner.reservation, mode: 'PERSON', during: dates, status: 'ACTIVE' },
      ]);
      expect((await observer.query('SELECT id,reservation_id,person_id,during::text,status FROM reservation_member WHERE person_id=$1', [personId])).rows).toEqual([
        { id: winner.member, reservation_id: winner.reservation, person_id: personId, during: dates, status: 'ACTIVE' },
      ]);
      expect((await observer.query('SELECT id,reservation_id,room_id,during::text,status,active,exclusive,gender_key FROM room_stay WHERE room_id=ANY($1::uuid[])', [roomIds])).rows).toEqual([
        { id: winner.stay, reservation_id: winner.reservation, room_id: room.room, during: dates, status: 'RESERVED', active: true, exclusive: false, gender_key: 'MALE' },
      ]);
      expect((await observer.query('SELECT id,room_stay_id,reservation_id,member_id,person_id,room_id,bed_id,during::text,active FROM room_stay_occupant WHERE person_id=$1 OR room_id=ANY($2::uuid[])', [personId, roomIds])).rows).toEqual([
        { id: winner.occupant, room_stay_id: winner.stay, reservation_id: winner.reservation, member_id: winner.member, person_id: personId, room_id: room.room, bed_id: room.beds[0], during: dates, active: true },
      ]);
      expect((await observer.query('SELECT occupant_id,person_id,during::text,active FROM person_hold WHERE person_id=$1', [personId])).rows).toEqual([
        { occupant_id: winner.occupant, person_id: personId, during: dates, active: true },
      ]);
      expect((await observer.query('SELECT room_stay_id,room_id,bed_id,occupant_id,during::text,active FROM bed_hold WHERE room_id=ANY($1::uuid[])', [roomIds])).rows).toEqual([
        { room_stay_id: winner.stay, room_id: room.room, bed_id: room.beds[0], occupant_id: winner.occupant, during: dates, active: true },
      ]);
    });
  });
  it('INV-A different rooms sharing all catalog parents can finish writes before either transaction commits', async () => {
    const f = await committedCatalog();
    const sibling = { ...f, room: randomUUID(), beds: [randomUUID(), randomUUID()] };
    await clients(2, async ([first, second]) => {
      if (!first || !second) throw new Error('Missing independent connections');
      await first.query('BEGIN');
      await first.query("INSERT INTO room(id,building_id,floor_id,room_type_id,number,kind) VALUES($1::uuid,$2,$3,$4,$5,'GUEST')", [sibling.room, f.building, f.floor, f.type, syntheticLabel(sibling.room)]);
      for (const [i, bed] of sibling.beds.entries()) await first.query('INSERT INTO bed(id,room_id,label) VALUES($1,$2,$3)', [bed, sibling.room, `合成${i}床`]);
      await first.query('COMMIT');
      await first.query('BEGIN'); await second.query('BEGIN');
      await lockCatalogRooms(first, [f]); await block(first, f); await validate(first);
      await second.query("SET LOCAL statement_timeout='1s'");
      await lockCatalogRooms(second, [sibling]); await block(second, sibling); await validate(second);
      await second.query('COMMIT'); await first.query('COMMIT');
    });
  });
  it.each(['policy', 'closure', 'add-bed', 'reactivate-bed'] as const)('INV-A/B %s and allocation race checks both commit orders', async (change) => {
    for (const firstWriter of ['catalog', 'allocation'] as const) {
      const f = await committedCatalog(), addedBed = randomUUID();
      await clients(3, async ([first, second, observer]) => {
        if (!first || !second || !observer) throw new Error('Missing independent connections');
        if (change === 'reactivate-bed') await observer.query("INSERT INTO bed(id,room_id,label,active) VALUES($1,$2,'合成停用床',false)", [addedBed, f.room]);
        await markPid(second);
        const mutate = async (client: PoolClient) => {
          if (change === 'policy') await client.query("UPDATE room_type SET gender_policy='FEMALE' WHERE id=$1", [f.type]);
          else if (change === 'closure') await client.query("INSERT INTO room_closure(id,room_id,during,type,reason) VALUES($1,$2,$3,'OTHER','合成并发停用')", [randomUUID(), f.room, dates]);
          else if (change === 'add-bed') await client.query("INSERT INTO bed(id,room_id,label) VALUES($1,$2,'合成新床')", [addedBed, f.room]);
          else await client.query('UPDATE bed SET active=true WHERE id=$1', [addedBed]);
        };
        await first.query('BEGIN');
        if (firstWriter === 'catalog') await mutate(first); else await block(first, f);
        const pending = transaction(second, async () => { if (firstWriter === 'catalog') await block(second, f); else await mutate(second); });
        await waitBlocked(observer, second);
        await first.query('COMMIT');
        const result = await pending;
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error).toMatchObject({ code: '23514', message: change === 'policy' ? 'ROOM_GENDER_CONFLICT' : change === 'closure' ? 'ROOM_CLOSURE_CONFLICT' : 'EXCLUSIVE_BED_COVERAGE' });
      });
    }
  });
  it('INV-A repeatable-read stale snapshots receive serialization failure after a room is closed', async () => {
    const f = await committedCatalog();
    await clients(2, async ([first, stale]) => {
      if (!first || !stale) throw new Error('Missing independent connections');
      await stale.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await stale.query('SELECT id FROM room WHERE id=$1', [f.room]);
      await first.query("INSERT INTO room_closure(id,room_id,during,type,reason) VALUES($1,$2,$3,'OTHER','合成先提交停用')", [randomUUID(), f.room, dates]);
      await expect(block(stale, f)).rejects.toMatchObject({ code: '40001' });
    });
  });
  it('INV-A sorted room prelocks survive opposite request order across multiple stays without deadlock', async () => {
    const a = await committedCatalog(), b = await committedCatalog();
    await clients(3, async ([first, second, observer]) => {
      if (!first || !second || !observer) throw new Error('Missing independent connections');
      await markPid(second);
      await first.query('BEGIN'); await lockCatalogRooms(first, [a, b]);
      await block(first, a); await block(first, b);
      const pending = transaction(second, async () => {
        await lockCatalogRooms(second, [b, a]);
        await block(second, b, '[2099-01-03,2099-01-05)');
        await block(second, a, '[2099-01-03,2099-01-05)');
      });
      await waitBlocked(observer, second); await first.query('COMMIT');
      expect(await pending).toMatchObject({ ok: true });
    });
  });
  it('INV-A restoring an inactive bed and all exclusive claims atomically is valid', async () => isolated(async (client) => {
    const f = await catalog(client), bed = randomUUID();
    await client.query("INSERT INTO bed(id,room_id,label,active) VALUES($1,$2,'合成停用床',false)", [bed, f.room]);
    const s = await block(client, f); await validate(client);
    await client.query('UPDATE bed SET active=true WHERE id=$1', [bed]);
    await client.query('INSERT INTO bed_hold(id,room_stay_id,room_id,bed_id,during,active) VALUES($1,$2,$3,$4,$5,true)', [randomUUID(), s.stay, f.room, bed, dates]);
    await validate(client);
  }));
});


describe('INV-F append-only event and segment identity history', () => {
  it.each(['UPDATE', 'DELETE', 'TRUNCATE'] as const)('reservation events reject %s even before references exist', async (operation) => isolated(async (client) => {
    const order = await reservation(client), event = randomUUID();
    await client.query("INSERT INTO reservation_event(id,reservation_id,type) VALUES($1,$2,'CREATED')", [event, order]);
    await validate(client);
    const statement = operation === 'UPDATE' ? "UPDATE reservation_event SET type='CHANGED' WHERE id=$1" : operation === 'DELETE' ? 'DELETE FROM reservation_event WHERE id=$1' : 'TRUNCATE reservation_event CASCADE';
    await expect(client.query(statement, operation === 'TRUNCATE' ? [] : [event])).rejects.toThrow('HISTORY_APPEND_ONLY');
  }));
  it('moving an existing occupant to another bed requires a new history segment', async () => isolated(async (client) => {
    const f = await catalog(client), s = await shared(client, f, f.beds[0]!);
    await expect(client.query('UPDATE room_stay_occupant SET bed_id=$2 WHERE id=$1', [s.occupant, f.beds[1]])).rejects.toThrow('OCCUPANT_IDENTITY_IMMUTABLE');
  }));
  it('deleting an unreferenced card cannot bypass card-return guards', async () => isolated(async (client) => {
    const f = await catalog(client), s = await block(client, f), card = randomUUID();
    await client.query("INSERT INTO key_card(id,room_stay_id,room_id,valid,issue_kind,source) VALUES($1,$2,$3,'[2099-01-01T04:00:00Z,2099-01-03T04:00:00Z)','NEW','MANUAL')", [card, s.stay, f.room]);
    await expect(client.query('DELETE FROM key_card WHERE id=$1', [card])).rejects.toThrow('CARD_HISTORY_REQUIRED');
  }));
});
