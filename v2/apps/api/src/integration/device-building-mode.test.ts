import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDatabase } from '@hms/db';
import { sql } from 'kysely';
import { createDesk, pairDevice } from '../device-control.js';
import { digest } from '../security.js';
import { BuildingResponseSchema, DeskResponseSchema } from '@hms/contracts';
import { saveBuilding, saveRoom } from '../inventory-catalog.js';
import { noStayFacts } from '../inventory-facts.js';
let handle: ReturnType<typeof createDatabase>;
beforeAll(() => { handle = createDatabase(inject('databaseUrl')); });
afterAll(async () => handle?.destroy());
async function fixture(withCode = false) {
  const building = randomUUID(), floor = randomUUID(), room = randomUUID(), type = randomUUID();
  await handle.db.insertInto('building').values({ id: building, name: `合成模式楼-${syntheticLabel(building)}`, key_mode: 'MANUAL' }).execute();
  await handle.db.insertInto('floor').values({ id: floor, building_id: building, name: '合成层' }).execute();
  await handle.db.insertInto('room_type').values({ id: type, name: syntheticLabel(type), default_bed_count: 1, gender_policy: 'ANY' }).execute();
  await handle.db.transaction().execute(async db => {
  await db.insertInto('room').values({ id: room, building_id: building, floor_id: floor, room_type_id: type, number: '合成模式房', kind: 'GUEST', lock_code: withCode ? room : null }).execute();
  await db.insertInto('bed').values({ id: randomUUID(), room_id: room, label: '合成床' }).execute();
  });
  const input = { buildingId: building, floorId: floor, roomTypeId: type, number: '合成模式房', kind: 'GUEST' as const, genderPolicyOverride: null, lockCode: null, tags: [], position: null, expectedVersion: 1 };
  return { building, floor, room, type, input };
}
const mode = (value: Awaited<ReturnType<typeof fixture>>, keyMode: 'NONE' | 'MANUAL' | 'DEVICE', version = 1) => handle.db.transaction().execute(db => saveBuilding(db, { name: `合成模式楼-${syntheticLabel(value.building)}`, keyMode, expectedVersion: version }, value.building));
describe('KEY-01 KEY-10 INV-06 OPS-06 per-building device mode invariants', () => {
  it('enables device mode only after every active guest room has a lock mapping', async () => {
    const f = await fixture(); await expect(mode(f, 'DEVICE')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await handle.db.updateTable('room').set({ lock_code: f.room }).where('id', '=', f.room).execute();
    const second = randomUUID(); await handle.db.transaction().execute(async db => { await db.insertInto('room').values({ id: second, building_id: f.building, floor_id: f.floor, room_type_id: f.type, number: '合成未配门锁', kind: 'GUEST' }).execute(); await db.insertInto('bed').values({ id: randomUUID(), room_id: second, label: 'B1' }).execute(); });
    await expect(mode(f, 'DEVICE')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await handle.db.updateTable('room').set({ archived_at: new Date() }).where('id', '=', second).execute();
    expect(BuildingResponseSchema.parse((await mode(f, 'DEVICE')).body).building.keyMode).toBe('DEVICE');
  });
  it('cannot create an unmapped guest room or clear a mapped room while the building uses devices', async () => {
    const f = await fixture(true); await handle.db.updateTable('building').set({ key_mode: 'DEVICE' }).where('id', '=', f.building).execute();
    await expect(handle.db.transaction().execute(db => saveRoom(db, noStayFacts, f.input, f.room))).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(handle.db.transaction().execute(db => saveRoom(db, noStayFacts, { ...f.input, number: '合成缺门锁新房' }))).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
  it('device outages never prevent switching to manual and preserving existing lock mappings', async () => {
    const f = await fixture(true); await handle.db.updateTable('building').set({ key_mode: 'DEVICE' }).where('id', '=', f.building).execute();
    expect(BuildingResponseSchema.parse((await mode(f, 'MANUAL')).body).building.keyMode).toBe('MANUAL');
    expect((await handle.db.selectFrom('room').select('lock_code').where('id', '=', f.room).executeTakeFirstOrThrow()).lock_code).toBe(f.room);
    await handle.db.transaction().execute(db => saveRoom(db, noStayFacts, f.input, f.room));
    await expect(mode(f, 'DEVICE', 2)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
  it('mode change racing with mapping removal preserves the invariant with one rejection', async () => {
    const f = await fixture(true);
    const result = await Promise.allSettled([mode(f, 'DEVICE'), handle.db.transaction().execute(db => saveRoom(db, noStayFacts, f.input, f.room))]);
    expect(result.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const row = await handle.db.selectFrom('room as r').innerJoin('building as b', 'b.id', 'r.building_id').select(['b.key_mode', 'r.lock_code']).where('r.id', '=', f.room).executeTakeFirstOrThrow();
    expect(row.key_mode !== 'DEVICE' || row.lock_code !== null).toBe(true);
  });
  it('database constraints also reject direct writes that bypass the application guard', async () => {
    const f = await fixture();
    await expect(handle.db.updateTable('building').set({ key_mode: 'DEVICE' }).where('id', '=', f.building).execute()).rejects.toMatchObject({ code: '23514' });
    await handle.db.updateTable('room').set({ lock_code: f.room }).where('id', '=', f.room).execute();
    await handle.db.updateTable('building').set({ key_mode: 'DEVICE' }).where('id', '=', f.building).execute();
    await expect(handle.db.updateTable('room').set({ lock_code: null }).where('id', '=', f.room).execute()).rejects.toMatchObject({ code: '23514' });
    await expect(handle.db.insertInto('room').values({ id: randomUUID(), building_id: f.building, floor_id: f.floor, room_type_id: f.type, kind: 'GUEST', number: '合成越过保护' }).execute()).rejects.toMatchObject({ code: '23514' });
  });
});

describe('KEY-10 safe manual fallback preserves physical uncertainty', () => {
  it('cancels only pending writes and never revives them when DEVICE mode is restored', async () => {
    const f = await fixture(true), actor = '00000000-0000-4000-8000-000000000001';
    await mode(f, 'DEVICE');
    const desk = DeskResponseSchema.parse((await handle.db.transaction().execute(db => createDesk(db, actor, { name: syntheticLabel(), buildingIds: [f.building], staffIds: [actor] }))).body).desk;
    const code = randomBytes(32).toString('base64url'), secret = randomBytes(32).toString('base64url');
    await handle.db.insertInto('device_pairing').values({ id: randomUUID(), desk_id: desk.id, created_by: actor, code_digest: digest(`device-pairing:v1:${code}`), created_at: sql<Date>`statement_timestamp()`, expires_at: sql<Date>`statement_timestamp()+interval '10 minutes'` }).execute();
    const { device } = await handle.db.transaction().execute(db => pairDevice(db, { pairingCode: code, clientSecret: secret, programVersion: '0.8.0' }, randomUUID()));
    const ids: Record<string, string> = {};
    for (const state of ['PENDING', 'CLAIMED', 'UNKNOWN'] as const) {
      const id = randomUUID(); ids[state] = id;
      await handle.db.insertInto('device_command').values({ id, actor_id: actor, desk_id: desk.id, target_device_id: device.id, room_id: f.room, room_stay_id: null, key_card_id: null,
        kind: 'CHECKOUT', state, payload: { kind: 'CHECKOUT', lockCode: f.room }, context: {},
        ...(state === 'PENDING' ? {} : { claimed_at: sql<Date>`statement_timestamp()`, unknown_after: sql<Date>`statement_timestamp()+interval '360 seconds'` }) }).execute();
    }
    await mode(f, 'MANUAL', 2); await mode(f, 'DEVICE', 3);
    const rows = await handle.db.selectFrom('device_command').select(['id', 'state', 'business_state', 'claimed_at']).where('room_id', '=', f.room).execute();
    expect(rows.find(row => row.id === ids['PENDING'])).toMatchObject({ state: 'FAILED', business_state: 'NO_CHANGE', claimed_at: null });
    expect(rows.find(row => row.id === ids['CLAIMED'])).toMatchObject({ state: 'CLAIMED' });
    expect(rows.find(row => row.id === ids['UNKNOWN'])).toMatchObject({ state: 'UNKNOWN' });
    expect(await handle.db.selectFrom('device_command_result').select('command_id').where('command_id', 'in', Object.values(ids)).execute()).toHaveLength(0);
  });
});
