import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { BuildingsResponseSchema, CardBatchResponseSchema, RoomResponseSchema } from '@hms/contracts';
import { businessDateAt } from '@hms/domain';
import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { teamFixture } from './team-test-fixtures.js';

it('INV-05 LED-02 HK-06 详情只关联当前住宿，保洁摘要不含领卡资料', async () => {
  const f = await teamFixture();
  try {
    const building = randomUUID(), floor = randomUUID(), roomId = randomUUID(), type = randomUUID();
    await f.app.runtime.db.transaction().execute(async db => {
      await db.insertInto('building').values({ id: building, name: syntheticLabel(building), key_mode: 'MANUAL' }).execute();
      await db.insertInto('floor').values([
        { id: randomUUID(), building_id: building, name: '合成空层', sort_order: 1 },
        { id: floor, building_id: building, name: '合成二层', sort_order: 2 },
      ]).execute();
      await db.insertInto('room_type').values({ id: type, name: syntheticLabel(type), gender_policy: 'MALE', default_bed_count: 1 }).execute();
      await db.insertInto('room').values({ id: roomId, building_id: building, floor_id: floor, room_type_id: type, number: '201', kind: 'GUEST' }).execute();
      await db.insertInto('bed').values({ id: randomUUID(), room_id: roomId, label: '合成床', active: true }).execute();
    });
    const catalog = BuildingsResponseSchema.parse((await f.read('/buildings')).json());
    expect(catalog.buildings.find(item => item.id === building)?.firstRoomFloorId).toBe(floor);

    const expiresOn = businessDateAt(new Date(Date.now() + 86400000));
    const input = { cardCount: 3, expiresOn, purpose: 'GUEST', rooms: [{ roomId }] };
    const active = await f.write('/card-batches', { ...input, recipientName: '合成领卡甲', teamName: '合成团队' });
    expect(active.statusCode, active.body).toBe(201);
    const batch = CardBatchResponseSchema.parse(active.json()).batch;
    const other = await f.write('/card-batches', { ...input, recipientName: '合成领卡乙', registerOnly: true });
    expect(other.statusCode, other.body).toBe(201);
    expect((await f.write('/card-batches/' + batch.id + '/returns', { expectedReturnedCount: 0, count: 1 })).statusCode).toBe(200);

    const path = '/rooms/' + roomId;
    const detail = RoomResponseSchema.parse((await f.read(path)).json()).room;
    expect(detail.current).toMatchObject({ cleaning: null, stays: [{
      id: batch.rooms[0]!.stayId, teamName: '合成团队',
      batch: { id: batch.id, recipientName: '合成领卡甲', expiresOn, cardCount: 3, returnedCount: 1 },
    }] });
    expect(RoomResponseSchema.parse((await f.read(path + '?date=2000-01-01')).json()).room.current).toBeUndefined();
    expect((await f.read(path, f.cleaner)).statusCode).toBe(403);
    const summary = await f.read('/floors/' + floor + '/rooms', f.cleaner);
    expect(summary.statusCode).toBe(200);
    expect(summary.body).not.toMatch(/合成领卡|合成团队|recipientName|returnedCount/);
  } finally {
    await f.app.close();
  }
});
