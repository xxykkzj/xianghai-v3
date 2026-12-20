import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { createDatabase } from '../../src/index.js';
import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';

const handle = createDatabase(inject('databaseUrl'));
afterAll(() => handle.destroy());
async function isolated(body: (client: PoolClient) => Promise<void>) {
  const client = await handle.pool.connect();
  try { await client.query('BEGIN'); await body(client); }
  finally { await client.query('ROLLBACK'); client.release(); }
}
async function block(client: PoolClient) {
  const building = randomUUID(), floor = randomUUID(), type = randomUUID(), room = randomUUID(), bed = randomUUID(), reservation = randomUUID(), stay = randomUUID(), hold = randomUUID();
  await client.query("INSERT INTO building(id,name,key_mode) VALUES($1,$2,'NONE')", [building, syntheticLabel(building)]);
  await client.query('INSERT INTO floor(id,building_id,name) VALUES($1,$2,$3)', [floor, building, syntheticLabel(floor)]);
  await client.query("INSERT INTO room_type(id,name,default_bed_count,gender_policy) VALUES($1,$2,1,'ANY')", [type, syntheticLabel(type)]);
  await client.query("INSERT INTO room(id,building_id,floor_id,room_type_id,number,kind) VALUES($1,$2,$3,$4,$5,'GUEST')", [room, building, floor, type, syntheticLabel(room)]);
  await client.query("INSERT INTO bed(id,room_id,label) VALUES($1,$2,'Synthetic bed')", [bed, room]);
  await client.query("INSERT INTO reservation(id,reference,source,mode,during) VALUES($1::uuid,$1::text,'FRONT_DESK','ROOM_BLOCK','[2099-08-01,2099-08-03)')", [reservation]);
  await client.query("INSERT INTO room_stay(id,reservation_id,room_id,during,exclusive,gender_key) VALUES($1,$2,$3,'[2099-08-01,2099-08-03)',true,'MALE')", [stay, reservation, room]);
  await client.query("INSERT INTO bed_hold(id,room_stay_id,room_id,bed_id,during,active) VALUES($1,$2,$3,$4,'[2099-08-01,2099-08-03)',true)", [hold, stay, room, bed]);
  await client.query('SET CONSTRAINTS ALL IMMEDIATE');
  await client.query('SET CONSTRAINTS ALL DEFERRED');
  return { room, hold };
}
const mode = async (client: PoolClient) => (await client.query<{ plan_cache_mode: string }>('SHOW plan_cache_mode')).rows[0]!.plan_cache_mode;

describe('INV-A M10 occupancy plan reuse preserves live constraint evaluation', () => {
  it('INV-A limits the planning policy to the room validation call and leaves ordinary callers on auto', async () => isolated(async client => {
    const settings = await client.query<{ proname: string; proconfig: string[] | null }>("SELECT proname,proconfig FROM pg_proc WHERE oid IN ('occupancy_validate_room(uuid)'::regprocedure,'occupancy_validate_m3(uuid)'::regprocedure,'occupancy_validate_housekeeping(uuid)'::regprocedure)");
    expect(settings.rows.find(row => row.proname === 'occupancy_validate_room')?.proconfig ?? []).toContain('plan_cache_mode=force_generic_plan');
    for (const row of settings.rows.filter(row => row.proname !== 'occupancy_validate_room')) expect(row.proconfig ?? []).not.toContain('plan_cache_mode=force_generic_plan');
    await client.query('SET LOCAL plan_cache_mode=auto');
    const fixture = await block(client);
    await client.query('SELECT occupancy_validate_room($1)', [fixture.room]);
    expect(await mode(client)).toBe('auto');
  }));
  it('INV-A restores an explicit caller policy after both successful validation and a caught constraint exception', async () => isolated(async client => {
    await client.query('SET LOCAL plan_cache_mode=force_custom_plan');
    const fixture = await block(client);
    await client.query('SELECT occupancy_validate_room($1)', [fixture.room]);
    expect(await mode(client)).toBe('force_custom_plan');
    await client.query('UPDATE bed_hold SET active=false WHERE id=$1', [fixture.hold]);
    await client.query(`CREATE FUNCTION pg_temp.caught_occupancy_policy(target uuid) RETURNS text LANGUAGE plpgsql AS $$
      DECLARE failure text;
      BEGIN
        BEGIN
          PERFORM occupancy_validate_room(target);
          RAISE EXCEPTION 'EXPECTED_CONSTRAINT_FAILURE';
        EXCEPTION WHEN check_violation THEN
          GET STACKED DIAGNOSTICS failure = MESSAGE_TEXT;
          IF failure <> 'EXCLUSIVE_BED_COVERAGE' THEN RAISE; END IF;
        END;
        RETURN current_setting('plan_cache_mode');
      END;
    $$`);
    const caught = await client.query<{ policy: string }>('SELECT pg_temp.caught_occupancy_policy($1) AS policy', [fixture.room]);
    expect(caught.rows[0]?.policy).toBe('force_custom_plan');
    expect(await mode(client)).toBe('force_custom_plan');
  }));
  it('INV-A reads current rows and the current room parameter after repeated successful checks in the same transaction', async () => isolated(async client => {
    const first = await block(client), second = await block(client);
    for (let n = 0; n < 8; n++) await client.query('SELECT occupancy_validate_room($1)', [n % 2 ? first.room : second.room]);
    await client.query('UPDATE bed_hold SET active=false WHERE id=$1', [second.hold]);
    await client.query('SELECT occupancy_validate_room($1)', [first.room]);
    await expect(client.query('SET CONSTRAINTS ALL IMMEDIATE')).rejects.toThrow('EXCLUSIVE_BED_COVERAGE');
  }));
});
