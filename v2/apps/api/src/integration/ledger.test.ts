import type { EncryptedDraftPayload } from '@hms/domain/server';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';
import { sql } from 'kysely';
import { CardBatchListSchema, CardBatchResponseSchema, OperationReceiptSchema } from '@hms/contracts';
import { businessDateAt, ledgerStayRange } from '@hms/domain';
import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { createDevelopmentApplication } from '../dev-application.js';
import { syncStayHolds } from '../stay-common.js';
import { returnCards } from '../ledger-write.js';
import { commitAllocation } from '../reservation-allocation.js';
import { lockReservationRooms } from '../reservation-locks.js';
import { integrationPersonalDataConfig } from './personal-data-test-config.js';

const origin = 'http://127.0.0.1:5173';
const url = '/api/card-batches';
const logs: Record<string, unknown>[] = [];
let app: Awaited<ReturnType<typeof createDevelopmentApplication>>;
type Session = { cookie: string; 'x-csrf-token': string };
let front: Session, admin: Session;

async function login(n: number) {
  const result = await app.app.inject({ method: 'POST', url: '/api/dev/login',
    headers: { origin, 'idempotency-key': randomUUID() }, payload: { staffId: '00000000-0000-4000-8000-00000000000' + n } });
  expect(result.statusCode).toBe(201);
  return { cookie: result.cookies.map(c => c.name + '=' + c.value).join('; '), 'x-csrf-token': result.json<{csrfToken:string}>().csrfToken };
}
beforeAll(async () => {
  app = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: false,
    developmentKey: 'synthetic-ledger-session-key-32-bytes', personalData: integrationPersonalDataConfig(),
    logSink: entry => logs.push(entry) });
  front = await login(2);
  admin = await login(1);
});
afterAll(async () => { await app?.close(); });

function write(payload: object, path = '', key: string = randomUUID(), session = front) {
  return app.app.inject({ method: path.endsWith('/rooms') ? 'PATCH' : 'POST', url: url + path, payload,
    headers: { origin, ...session, 'idempotency-key': key } });
}
async function list(query: Record<string, string>) {
  const result = query.q ? await write(query, '/search')
    : await app.app.inject({ url: url + '?' + new URLSearchParams(query).toString(), headers: front });
  expect(result.statusCode, result.body).toBe(200);
  return CardBatchListSchema.parse(result.json());
}
async function room(gender: 'MALE' | 'FEMALE' = 'MALE', names?: { buildingName?: string; roomNumber?: string }) {
  const building = randomUUID(), floor = randomUUID(), type = randomUUID(), roomId = randomUUID();
  await app.runtime.db.transaction().execute(async db => {
    await db.insertInto('building').values({ id: building, name: names?.buildingName ?? syntheticLabel(building), key_mode: 'MANUAL' }).execute();
    await db.insertInto('floor').values({ id: floor, building_id: building, name: syntheticLabel(floor) }).execute();
    await db.insertInto('room_type').values({ id: type, name: syntheticLabel(type), default_bed_count: 2, gender_policy: gender }).execute();
    await db.insertInto('room').values({ id: roomId, building_id: building, floor_id: floor, room_type_id: type,
      number: names?.roomNumber ?? syntheticLabel(roomId), kind: 'GUEST' }).execute();
    await db.insertInto('bed').values(['甲','乙'].map(label => ({ id: randomUUID(), room_id: roomId, label }))).execute();
  });
  return { roomId, gender };
}
function input(...rooms: Awaited<ReturnType<typeof room>>[]) {
  return { recipientName: syntheticLabel(randomUUID()), cardCount: 3, expiresOn: businessDateAt(new Date(Date.now() + 86400000)),
    purpose: 'GUEST', rooms };
}
async function create(payload: object) {
  const response = await write(payload);
  expect(response.statusCode, response.body).toBe(201);
  return CardBatchResponseSchema.parse(response.json()).batch;
}

async function audit(type: 'room' | 'card_batch', id: string) {
  const result = await app.app.inject({ url: '/api/audit/' + type + '/' + id, headers: admin });
  expect(result.statusCode, result.body).toBe(200);
  return result.json<{ events: { action: string; entity_id: string }[] }>().events;
}

it('LED-01 LED-02 LED-03 一批多间，空名单整房占床，支持按楼栋与房号搜索，无逐卡操作', async () => {
  const data = input(await room(), await room('FEMALE'));
  const batch = await create({ ...data, cardNumbers: ['968031', null] });
  expect(batch).toMatchObject({ headcount: null, cardNumbers: ['NO.968031', null], status: 'in_use', needsReview: false });
  expect(batch.rooms).toHaveLength(2);
  const db = app.runtime.db;
  const range = ledgerStayRange(businessDateAt(batch.issuedAt), data.expiresOn)!;
  for (const link of batch.rooms) {
    const stay = await db.selectFrom('room_stay').selectAll().where('id', '=', link.stayId!).executeTakeFirstOrThrow();
    expect(stay).toMatchObject({ status: 'IN_HOUSE', exclusive: true, during: '[' + range.from + ',' + range.to + ')' });
    expect(await db.selectFrom('bed_hold').select('id').where('room_stay_id', '=', stay.id).where('active','=',true).execute()).toHaveLength(2);
    expect(await db.selectFrom('reservation_member').select('id').where('reservation_id','=',stay.reservation_id).execute()).toEqual([]);
    expect(await db.selectFrom('key_card').select('id').where('room_stay_id','=',stay.id).execute()).toEqual([]);
    expect((await list({ q: link.roomNumber })).items).toContainEqual(batch);
  }
  const tag = randomUUID().slice(0, 8);
  const eastBuilding = '合成东楼' + tag, westBuilding = '合成西楼' + tag;
  const eastBatch = await create(input(await room('MALE', { buildingName: eastBuilding, roomNumber: '102' })));
  const westBatch = await create(input(await room('MALE', { buildingName: westBuilding, roomNumber: '102' })));
  for (const q of [eastBuilding, eastBuilding + '/102', eastBuilding + ' ／ 102', eastBuilding + '102', eastBuilding + ' 102']) {
    const found = (await list({ q })).items;
    expect(found).toContainEqual(eastBatch);
    expect(found).not.toContainEqual(westBatch);
  }
  const byNumber = await list({ q: '102' });
  expect(byNumber.items).toEqual(expect.arrayContaining([eastBatch, westBatch]));
  const legacy = await app.app.inject({ url: url + '?q=102', headers: front });
  expect(legacy.json()).toEqual(byNumber);
  expect((await list({ q: '/' })).items).not.toContainEqual(eastBatch);
});

it('LED-01 LED-02 LED-05 补登记按北京零点后的实际时刻制卡、占床和查询入住历史', async () => {
  const target = await room(), data = input(target);
  const from = businessDateAt(new Date(Date.now() - 2 * 86_400_000));
  const occurredAt = from + 'T00:15';
  const at = new Date(occurredAt + ':00+08:00');
  const batch = await create({ ...data, occurredAt });
  expect(batch.issuedAt).toBe(at.toISOString());
  const stayId = batch.rooms[0]!.stayId!;
  const range = ledgerStayRange(from, data.expiresOn)!;
  const db = app.runtime.db;
  const holds = await db.selectFrom('bed_hold').select('during').where('room_stay_id', '=', stayId)
    .where('active', '=', true).execute();
  expect(holds).toHaveLength(2);
  for (const hold of holds) expect(hold.during).toBe('[' + from + ',' + range.to + ')');
  expect(await db.selectFrom('stay_event').select('occurred_at').where('room_stay_id', '=', stayId)
    .where('type', '=', 'CHECKED_IN').execute()).toEqual([{ occurred_at: at }]);
  const history = await post('people/stay-history/search', { roomId: target.roomId, from, to: from });
  expect(history.json()).toMatchObject({ items: [{ kind: 'stay', actualCheckInAt: batch.issuedAt,
    batch: { issuedAt: batch.issuedAt }, stay: { id: stayId, during: range } }] });
});

it.each([-8, 1])('LED-01 实际制卡时间偏移 %i 天超出补登记范围，整批拒绝', async offset => {
  const data = input();
  const result = await write({ ...data, occurredAt: new Date(Date.now() + offset * 86_400_000).toISOString() });
  expect(result.statusCode).toBe(400);
  expect(result.json()).toMatchObject({ code: 'VALIDATION_ERROR', details: { fields: [{ field: 'occurredAt' }] } });
  expect((await list({ q: data.recipientName, status: 'all' })).total).toBe(0);
});

it('LED-02 LED-05 已过期批次补登记及加房只记领卡历史', async () => {
  const first = await room(), second = await room();
  const expiresOn = businessDateAt(new Date(Date.now() - 86_400_000));
  const occurredAt = businessDateAt(new Date(Date.now() - 3 * 86_400_000)) + 'T23:30:00+08:00';
  const batch = await create({ ...input(first), expiresOn, occurredAt });
  expect(batch).toMatchObject({ status: 'overdue', needsReview: true, rooms: [{ stayId: null }] });
  const add = await write({ action: 'add', rooms: [second] }, '/' + batch.id + '/rooms');
  expect(add.json()).toMatchObject({ batch: { needsReview: true, rooms: [{ stayId: null }, { stayId: null }] } });
  expect(await app.runtime.db.selectFrom('room_stay').select('id').where('room_id', 'in', [first.roomId, second.roomId])
    .execute()).toEqual([]);
  const history = await post('people/stay-history/search', { roomId: first.roomId });
  expect(history.json()).toMatchObject({ items: [{ kind: 'card_only', actualCheckInAt: null,
    batch: { issuedAt: new Date(occurredAt).toISOString() } }] });
});

it('LED-02 补登记覆盖过去的停用日时拒绝占房，仍可按实际时间只登记', async () => {
  const target = await room();
  const from = businessDateAt(new Date(Date.now() - 3 * 86_400_000));
  const to = businessDateAt(new Date(Date.now() - 2 * 86_400_000));
  await app.runtime.db.insertInto('room_closure').values({
    id: randomUUID(), room_id: target.roomId, during: '[' + from + ',' + to + ')',
    type: 'MAINTENANCE', reason: '合成维修', created_by: null,
  }).execute();
  const data = { ...input(target), occurredAt: from + 'T08:00:00+08:00' };
  expect((await write(data)).json()).toMatchObject({ code: 'ALLOCATION_CLOSED' });
  const saved = await create({ ...data, registerOnly: true });
  expect(saved).toMatchObject({ issuedAt: new Date(data.occurredAt).toISOString(), needsReview: true, rooms: [{ stayId: null }] });
});

it('LED-02 到期日仍受停用检查，报出房号和停用原因', async () => {
  const target = await room();
  const data = input(target);
  const until = ledgerStayRange(data.expiresOn, data.expiresOn)!.to;
  await app.runtime.db.insertInto('room_closure').values({
    id: randomUUID(), room_id: target.roomId, during: '[' + data.expiresOn + ',' + until + ')',
    type: 'MAINTENANCE', reason: '合成维修', created_by: null,
  }).execute();
  const response = await write(data);
  expect(response.statusCode).toBe(409);
  expect(response.json()).toMatchObject({ code: 'ALLOCATION_CLOSED',
    details: { issues: [{ roomNumber: syntheticLabel(target.roomId), message: expect.stringContaining('停用') }] } });
  expect((await list({ q: data.recipientName, status: 'all' })).total).toBe(0);
});

it('INV-A 两人抢一间只有一次成功，冲突带房号，允许改为只登记', async () => {
  const target = await room();
  const data = input(target);
  const results = await Promise.all([write(data), write(data, '', randomUUID(), admin)]);
  expect(results.map(r => r.statusCode).sort()).toEqual([201, 409]);
  expect(results.find(r => r.statusCode === 409)!.json()).toMatchObject({
    details: { issues: expect.arrayContaining([expect.objectContaining({ roomNumber: syntheticLabel(target.roomId), message: expect.any(String) })]) },
  });
  expect((await list({ q: data.recipientName })).total).toBe(1);
  const saved = await create({ ...data, registerOnly: true });
  expect(saved).toMatchObject({ needsReview: true, rooms: [{ stayId: null, roomId: target.roomId }] });
  expect(await app.runtime.db.selectFrom('room_stay').select('id').where('room_id','=',target.roomId).execute()).toHaveLength(1);
});

it('INV-G OPS-01 并发重放只有一笔台账和审计，回执稳定，保洁不能读写', async () => {
  const key = randomUUID(), data = input(await room());
  const [a,b] = await Promise.all([write(data,'',key), write(data,'',key)]);
  expect([a.statusCode,b.statusCode]).toEqual([201,201]);
  expect(a.json()).toEqual(b.json());
  const { batch } = CardBatchResponseSchema.parse(a.json());
  expect((await list({ q: data.recipientName })).total).toBe(1);
  const events = await app.runtime.db.selectFrom('audit_event').selectAll().where('entity_id','=',batch.id).execute();
  expect(events).toHaveLength(1);
  expect(JSON.stringify(events)).not.toContain(data.recipientName);
  expect((await write({ ...data, cardCount: 4 }, '', key)).statusCode).toBe(409);
  const receipt = await app.app.inject({ url: '/api/reservation-operations/' + key, headers: front });
  expect(OperationReceiptSchema.parse(receipt.json())).toMatchObject({ state: 'COMPLETED', body: a.json() });
  const cleaner = await login(3);
  expect((await app.app.inject({ url, headers: cleaner })).statusCode).toBe(403);
  expect((await write(data,'',randomUUID(),cleaner)).statusCode).toBe(403);
  const payload = { q: data.recipientName };
  expect((await write(payload, '/search', randomUUID(), cleaner)).statusCode).toBe(403);
  const noCsrf = await app.app.inject({ method: 'POST', url: url + '/search', payload,
    headers: { origin, cookie: front.cookie, 'idempotency-key': randomUUID() } });
  expect(noCsrf.json()).toMatchObject({ code: 'CSRF_INVALID' });
  const noKey = await app.app.inject({ method: 'POST', url: url + '/search', payload, headers: { origin, ...front } });
  expect(noKey.json()).toMatchObject({ code: 'IDEMPOTENCY_REQUIRED' });
  const denied = await app.runtime.db.selectFrom('audit_event').select('before_after').where('entity_id', '=', url + '/search').execute();
  expect(denied.length).toBeGreaterThan(0);
  expect(JSON.stringify([denied, logs])).not.toContain(data.recipientName);
});

function versions(...rooms: Awaited<ReturnType<typeof create>>['rooms']) {
  return Object.fromEntries(rooms.map(room => [room.stayId!, room.stayVersion!]));
}

it('LED-04 一段住宿版本已变化，整批不收卡、不离店、不建清扫', async () => {
  const batch = await create(input(await room(), await room()));
  const payload = { count: 1, expectedReturnedCount: 0, confirmDeparture: true,
    expectedStayVersions: versions(...batch.rooms), departureLinkIds: batch.rooms.map(room => room.linkId) };
  const db = app.runtime.db;
  await db.updateTable('room_stay').set({ version: sql<number>`version+1` }).where('id', '=', batch.rooms[1]!.stayId!).execute();
  const denied = await write(payload, '/' + batch.id + '/returns');
  expect(denied.statusCode).toBe(409);
  expect(denied.json()).toMatchObject({ code: 'LEDGER_RETURN_STALE', message: '情况已变化，请刷新后重新确认' });
  expect((await list({ q: batch.recipientName })).items[0]).toMatchObject({
    returnedCount: 0, rooms: [{ canDepart: true }, { canDepart: true }],
  });
  expect(await db.selectFrom('task').select('id').where('room_id', 'in', batch.rooms.map(room => room.roomId)).execute()).toEqual([]);
});

it('LED-04 分次收回拒绝旧版本且并发不超量，收齐不自动注销、退房或清扫', async () => {
  const batch = await create(input(await room()));
  const path = '/' + batch.id + '/returns', key = randomUUID();
  const stale = { count: 1, expectedReturnedCount: batch.returnedCount };
  const first = await write(stale, path, key);
  expect(first.statusCode).toBe(200);
  expect(first.json()).toMatchObject({ batch: { returnedCount: 1, markedDisabledInLock: false } });
  for (const body of [stale, { ...stale, confirmDeparture: true, expectedStayVersions: versions(...batch.rooms) }]) {
    const denied = await write(body, path);
    expect(denied.statusCode).toBe(409);
    expect(denied.json()).toMatchObject({ code: 'LEDGER_RETURN_STALE', message: '情况已变化，请刷新后重新确认' });
  }
  expect((await list({ q: batch.recipientName })).items[0]).toMatchObject({ returnedCount: 1, rooms: [{ canDepart: true }] });
  const results = await Promise.all([write({ count: 2, expectedReturnedCount: 1 },path), write({ count: 2, expectedReturnedCount: 1 },path,randomUUID(),admin)]);
  expect(results.map(r => r.statusCode).sort()).toEqual([200,409]);
  expect((await write({ count: 1, expectedReturnedCount: 0 }, path, key)).json()).toEqual(first.json());
  expect((await list({ q: batch.recipientName })).total).toBe(0);
  expect((await list({ q: batch.recipientName, status: 'returned' })).items[0]).toMatchObject({ returnedCount: 3, markedDisabledInLock: false });
  const link = batch.rooms[0]!;
  expect((await audit('card_batch', batch.id)).map(e => e.action)).toEqual([
    'reservation.ledger.created', 'reservation.ledger.returned', 'reservation.ledger.returned',
  ]);
  expect(await app.runtime.db.selectFrom('room_stay').select('status').where('id','=',link.stayId!).executeTakeFirst()).toEqual({status:'IN_HOUSE'});
  expect(await app.runtime.db.selectFrom('task').select('id').where('room_id','=',link.roomId).execute()).toEqual([]);
});

it('LED-04 收卡不足仍可离店，原键重试只收回一次并生成一张清扫任务', async () => {
  const batch = await create(input(await room()));
  const { linkId, roomId, stayId, reservationId } = batch.rooms[0]!;
  const path = '/' + batch.id + '/returns', key = randomUUID();
  const payload = { count: 1, expectedReturnedCount: 0, confirmDeparture: true, expectedStayVersions: versions(...batch.rooms) };
  const [result, replay] = await Promise.all([write(payload, path, key), write(payload, path, key)]);
  expect([result.statusCode, replay.statusCode]).toEqual([200, 200]);
  expect(replay.json()).toEqual(result.json());
  expect(CardBatchResponseSchema.parse(result.json())).toMatchObject({
    batch: { cardCount: 3, returnedCount: 1, markedDisabledInLock: false, status: 'in_use' },
    departedRooms: [{ linkId, roomId, stayId }],
  });
  const receipt = await app.app.inject({ url: '/api/reservation-operations/' + key, headers: front });
  expect(OperationReceiptSchema.parse(receipt.json())).toMatchObject({ state: 'COMPLETED', body: result.json() });
  const db = app.runtime.db;
  const stay = await db.selectFrom('room_stay').selectAll().where('id', '=', stayId!).executeTakeFirstOrThrow();
  expect(stay).toMatchObject({ status: 'CHECKED_OUT', actual_check_out_at: expect.any(Date), active: false });
  expect(await db.selectFrom('bed_hold').select('id').where('room_stay_id', '=', stayId!).where('active', '=', true).execute()).toEqual([]);
  const tasks = await db.selectFrom('task').select('id').where('room_id', '=', roomId)
    .where('type', '=', 'CLEANING').where('status', '=', 'PENDING').execute();
  expect(tasks).toHaveLength(1);
  expect(await db.selectFrom('task_source').select('task_id').where('room_stay_id', '=', stayId!).execute()).toEqual([{ task_id: tasks[0]!.id }]);
  expect(await db.selectFrom('reservation_event').select('id').where('reservation_id', '=', reservationId!)
    .where('type', '=', 'CHECKED_OUT').execute()).toHaveLength(1);
  const events = await db.selectFrom('audit_event').select('before_after').where('entity_id', '=', batch.id)
    .where('action', '=', 'reservation.ledger.returned').execute();
  expect(events).toEqual([{ before_after: expect.objectContaining({
    type: 'CHECKED_OUT', affectedStayIds: [stayId], before: expect.objectContaining({ returnedCount: 0 }),
    after: expect.objectContaining({ returnedCount: 1 }),
  }) }]);
  expect((await write(payload, path)).statusCode).toBe(409);
  expect((await list({ q: batch.recipientName })).items[0]).toMatchObject({ returnedCount: 1 });
});

it.each([false, true])('LED-04 只登记批次拒绝离店（登记房号 %s）', async withRoom => {
  const rooms = withRoom ? [await room()] : [];
  const batch = await create({ ...input(...rooms), registerOnly: true });
  const path = '/' + batch.id + '/returns';
  const denied = await write({ count: 1, expectedReturnedCount: 0, confirmDeparture: true, expectedStayVersions: { [randomUUID()]: 1 } }, path);
  expect(denied.statusCode, denied.body).toBe(409);
  expect(denied.json()).toMatchObject({ code: 'LEDGER_RETURN_STALE' });
  expect((await list({ q: batch.recipientName })).items[0]).toMatchObject({ returnedCount: 0 });
  if (withRoom) {
    expect(await app.runtime.db.selectFrom('task').select('id').where('room_id', '=', rooms[0]!.roomId).execute()).toEqual([]);
  }
});

it('LED-04 可部分离店，收齐后仍可零张确认剩余房间', async () => {
  const batch = await create(input(await room(), await room()));
  const first = batch.rooms[0]!, second = batch.rooms[1]!;
  const third = await room();
  const added = await write({ action: 'add', rooms: [third] }, '/' + batch.id + '/rooms');
  expect(added.statusCode, added.body).toBe(200);
  const thirdLink = CardBatchResponseSchema.parse(added.json()).batch.rooms.find(link => link.roomId === third.roomId)!;
  const path = '/' + batch.id + '/returns';
  const depart = { expectedReturnedCount: 0, confirmDeparture: true, expectedStayVersions: versions(first), departureLinkIds: [first.linkId] };
  const invalid = await write({ ...depart, count: 1, departureLinkIds: [first.linkId, randomUUID()] }, path);
  expect(invalid.statusCode, invalid.body).toBe(409);
  const partial = await write({ ...depart, count: 3 }, path);
  expect(partial.statusCode, partial.body).toBe(200);
  expect(CardBatchResponseSchema.parse(partial.json())).toMatchObject({
    batch: { returnedCount: 3 }, departedRooms: [{ stayId: first.stayId }],
  });
  const db = app.runtime.db;
  const remainingRoomIds = [second.roomId, thirdLink.roomId];
  expect(await db.selectFrom('room_stay').select('id').where('room_id', 'in', remainingRoomIds)
    .where('status', '=', 'IN_HOUSE').execute()).toHaveLength(2);
  expect(await db.selectFrom('task').select('id').where('room_id', 'in', remainingRoomIds).execute()).toEqual([]);

  const rest = await write({ count: 0, expectedReturnedCount: 3, confirmDeparture: true, expectedStayVersions: versions(second, thirdLink) }, path);
  expect(rest.statusCode, rest.body).toBe(200);
  expect(CardBatchResponseSchema.parse(rest.json())).toMatchObject({
    batch: { returnedCount: 3, markedDisabledInLock: false },
    departedRooms: expect.arrayContaining([{ linkId: second.linkId, roomId: second.roomId, stayId: second.stayId },
      { linkId: thirdLink.linkId, roomId: thirdLink.roomId, stayId: thirdLink.stayId }]),
  });
  expect(await db.selectFrom('task').select('id').where('room_id', 'in', remainingRoomIds)
    .where('type', '=', 'CLEANING').where('status', '=', 'PENDING').execute()).toHaveLength(2);
  expect((await write({ count: 0, expectedReturnedCount: 3, confirmDeparture: true, expectedStayVersions: versions(second, thirdLink) }, path)).statusCode).toBe(409);
});

it('LED-04 跨订单离店等待普通分房锁，订单与房间顺序相反也能完成', async () => {
  const db = app.runtime.db;
  const batch = await create({ ...input(await room(), await room()), registerOnly: true });
  const links = batch.rooms.sort((a, b) => a.roomId.localeCompare(b.roomId));
  const ids = [randomUUID(), randomUUID()].sort().reverse();
  const day = (offset: number) => businessDateAt(new Date(Date.now() + offset * 86_400_000));
  const during = '[' + day(-1) + ',' + day(2) + ')';
  // 固定订单和房间的反序关系，避免随机 UUID 让旧实现偶尔通过。
  await db.transaction().execute(async tx => {
    for (const [index, link] of links.entries()) {
      const id = ids[index]!, stayId = randomUUID();
      await tx.insertInto('reservation').values({ id, reference: id, mode: 'ROOM_BLOCK', source: 'FRONT_DESK', during }).execute();
      await tx.insertInto('room_stay').values({ id: stayId, reservation_id: id, room_id: link.roomId, during,
        exclusive: true, gender_key: 'MALE', status: 'IN_HOUSE', actual_check_in_at: new Date(batch.issuedAt) }).execute();
      await syncStayHolds(tx, stayId);
      await tx.updateTable('card_batch_room').set({ stay_id: stayId }).where('id', '=', link.linkId).execute();
    }
    await tx.updateTable('card_batch').set({ needs_review: false }).where('id', '=', batch.id).execute();
  });

  const current = (await list({ q: batch.recipientName })).items[0]!;
  let departure!: Promise<unknown>;
  await db.transaction().execute(async tx => {
    await lockReservationRooms(tx, [links[0]!.roomId]);
    let pid: number | undefined;
    departure = db.transaction().execute(async other => {
      pid = (await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(other)).rows[0]!.pid;
      return returnCards(other, batch.issuedBy, batch.id, { count: 3, expectedReturnedCount: 0, confirmDeparture: true, expectedStayVersions: versions(...current.rooms) });
    }).catch((error: unknown) => error);
    await vi.waitFor(async () => {
      if (!pid) throw new Error('等待离店事务启动');
      const locks = await sql<{ blocked: boolean }>`select pg_backend_pid() = any(pg_blocking_pids(${pid}::int)) as blocked`.execute(tx);
      expect(locks.rows[0]?.blocked).toBe(true);
    }, { timeout: 5000, interval: 10 });

    const id = randomUUID(), future = { from: day(4), to: day(5) };
    await tx.insertInto('reservation').values({ id, reference: id, mode: 'ROOM_BLOCK', source: 'FRONT_DESK',
      during: '[' + future.from + ',' + future.to + ')' }).execute();
    const allocation = await commitAllocation(tx, id, 1, links.map(({ roomId }) => ({
      clientId: randomUUID(), roomId, roomVersion: 1, during: future, mode: 'ROOM_BLOCK', allocationMode: 'EXCLUSIVE', gender: 'MALE',
    })), batch.issuedBy);
    expect(allocation.status).toBe(200);
  });
  expect(await departure).toMatchObject({ status: 200, body: { departedRooms: expect.arrayContaining(
    links.map(link => expect.objectContaining({ roomId: link.roomId }))) } });
}, 15_000);

it('LED-02 台账包房在住时拒绝同房另一段在住，即使计划日期不重叠', async () => {
  const target = await room();
  const batch = await create(input(target));
  const { roomId, stayId } = batch.rooms[0]!;
  const db = app.runtime.db;
  const otherStayId = randomUUID(), otherReservationId = randomUUID();
  const issuedAt = Date.parse(batch.issuedAt);
  const earlier = new Date(issuedAt - 4 * 86400000);
  const during = '[' + businessDateAt(earlier) + ',' + businessDateAt(new Date(issuedAt - 2 * 86400000)) + ')';
  await expect(db.transaction().execute(async tx => {
    await tx.insertInto('reservation').values({
      id: otherReservationId, reference: otherReservationId, source: 'FRONT_DESK', mode: 'ROOM_BLOCK', during,
    }).execute();
    await tx.insertInto('room_stay').values({
      id: otherStayId, reservation_id: otherReservationId, room_id: roomId, during,
      exclusive: true, gender_key: target.gender, status: 'IN_HOUSE', actual_check_in_at: earlier,
    }).execute();
    await syncStayHolds(tx, otherStayId);
  })).rejects.toMatchObject({ code: '23514', message: 'ACTUAL_ROOM_CONFLICT' });
  expect(await db.selectFrom('room_stay').select(['id', 'status']).where('room_id', '=', roomId).execute())
    .toEqual([{ id: stayId, status: 'IN_HOUSE' }]);
});

it('LED-03 无房团队按到期日、用途、逾期和团队分页，可按批次 ID 精确查看', async () => {
  const teamName = syntheticLabel(randomUUID());
  const data = { ...input(), teamName, expiresOn: '2020-02-29' };
  const first = await create(data);
  await create({ ...data, recipientName: syntheticLabel(randomUUID()) });
  expect(first).toMatchObject({ rooms: [], needsReview: false, status: 'overdue' });
  const query = { q: teamName, status: 'overdue', purpose: 'GUEST', expiresFrom: data.expiresOn, expiresTo: data.expiresOn, pageSize: '1' };
  for (const invalid of [{ extra: true }, { q: '名'.repeat(201) }, { pageSize: 101 }, { expiresTo: '2020-02-28' }]) {
    expect((await write({ ...query, ...invalid }, '/search')).statusCode).toBe(400);
  }
  const key = randomUUID();
  const result = await write({ ...query, q: first.recipientName }, '/search', key);
  expect(result.statusCode).toBe(200);
  expect(result.headers['cache-control']).toBe('no-store');
  expect(CardBatchListSchema.parse(result.json())).toMatchObject({ total: 1, items: [first] });
  expect(logs).toContainEqual(expect.objectContaining({
    requestId: result.headers['x-request-id'], method: 'POST', route: url + '/search', status: 200,
  }));
  expect(JSON.stringify(logs)).not.toContain(first.recipientName);
  expect(await app.runtime.db.selectFrom('idempotency').select('key').where('key', '=', key).execute()).toEqual([]);
  expect(await list({ ...query, page: '2' })).toMatchObject({ total: 2, items: [first] });
  expect((await list({ ...query, purpose: 'VISITOR' })).total).toBe(0);
  expect((await list({ q: teamName })).total).toBe(2);
  expect(await list({ ...query, batchId: first.id.toUpperCase() })).toMatchObject({ total: 1, items: [first] });
  expect(await list({ ...query, batchId: randomUUID() })).toMatchObject({ total: 0, items: [] });
  const response = await write({ count: 1, expectedReturnedCount: 0, markedDisabledInLock: true }, '/' + first.id + '/returns');
  expect(response.json()).toMatchObject({ batch: { returnedCount: 1, markedDisabledInLock: true, status: 'overdue' } });
  const returned = await write({ count: 2, expectedReturnedCount: 1 }, '/' + first.id + '/returns');
  expect(returned.statusCode).toBe(200);
  expect(await list({ batchId: first.id, status: 'all' })).toMatchObject({
    total: 1, items: [{ id: first.id, status: 'returned' }],
  });
});

it('LED-02 加房检查性别和清扫，失败整批回滚，移除保留原因并释放床位', async () => {
  const free = await room(), dirty = await room('FEMALE');
  const batch = await create(input());
  const path = '/' + batch.id + '/rooms';
  const rejected = await write({ action: 'add', rooms: [{ ...dirty, gender: 'MALE' }] }, path);
  const { building_id } = await app.runtime.db.selectFrom('room').select('building_id').where('id', '=', dirty.roomId).executeTakeFirstOrThrow();
  const location = { roomNumber: syntheticLabel(dirty.roomId), buildingName: syntheticLabel(building_id) };
  expect(rejected.json()).toMatchObject({ code: 'ALLOCATION_GENDER', details: { issues: expect.arrayContaining([expect.objectContaining(location)]) } });
  const db = app.runtime.db;
  await db.insertInto('task').values({ id: randomUUID(), room_id: dirty.roomId, type: 'CLEANING' }).execute();
  const blocked = await write({ action: 'add', rooms: [free,dirty] }, path);
  expect(blocked.json()).toMatchObject({ code: 'STAY_CLEANING_REQUIRED', details: { issues: [location] } });
  const added = await write({ action: 'add', rooms: [free] }, path);
  const link = CardBatchResponseSchema.parse(added.json()).batch.rooms[0]!;
  const request = { action: 'remove', linkId: link.linkId, reason: '合成误录未使用' };
  expect((await write(request, path)).json()).toMatchObject({ code: 'CARD_RETURN_REQUIRED' });
  expect((await write(input(free))).statusCode).toBe(409);
  const removal = { ...request, confirmRoomCardsCleared: true };
  expect((await write(removal, path)).json()).toMatchObject({ batch: { rooms: [] } });
  expect((await audit('room', free.roomId)).filter(e => e.entity_id === batch.id).map(e => e.action))
    .toEqual(['reservation.ledger.rooms', 'reservation.ledger.rooms']);
  expect(await db.selectFrom('card_batch_room').selectAll().where('id','=',link.linkId).executeTakeFirst())
    .toMatchObject({ removed_at: expect.any(Date), stay_id: link.stayId });
  await verifyRemoval(link.linkId, removal.reason);
  expect((await create(input(free))).rooms[0]!.stayId).not.toBe(link.stayId);
});

function post(url: string, payload: object, key = randomUUID()) {
  return app.app.inject({ method: 'POST', url: '/api/' + url, payload,
    headers: { origin, ...front, 'idempotency-key': key } });
}

async function verifyRemoval(linkId: string, reason: string) {
  const db = app.runtime.db;
  const row = await db.selectFrom('card_batch_room').selectAll().where('id', '=', linkId).executeTakeFirstOrThrow();
  const event = await db.selectFrom('audit_event').selectAll().where('id', '=', row.removal_reason_event_id!).executeTakeFirstOrThrow();
  expect(JSON.stringify([row, event])).not.toContain(reason);
  expect(event.before_after).toMatchObject({ confirmRoomCardsCleared: true, confirmedRoomIds: [row.room_id] });
  const encrypted = (event.before_after as { reasonProtected?: EncryptedDraftPayload }).reasonProtected;
  expect(encrypted).toBeDefined();
  expect(app.runtime.personalData!.auditReasons.decrypt(encrypted!, { eventId: event.id, actorId: event.actor_id! })).toEqual({ reason });
}

it('LED-02 LED-04 只登记的移房理由也加密，待核对跟随剩余关联，同房重加后拒绝旧注销', async () => {
  const a = await room(), b = await room();
  const batch = await create({ ...input(a,b), registerOnly: true });
  const path = '/' + batch.id + '/rooms';
  for (const [index, link] of batch.rooms.entries()) {
    const removal = { action: 'remove', linkId: link.linkId, reason: '合成核对人甲误录' };
    expect((await write(removal, path)).json()).toMatchObject({ code: 'CARD_RETURN_REQUIRED' });
    const response = await write({ ...removal, confirmRoomCardsCleared: true }, path);
    expect(response.json()).toMatchObject({ batch: { needsReview: index === 0 } });
    await verifyRemoval(link.linkId, removal.reason);
  }
  const added = await write({ action: 'add', rooms: [a,b] }, path);
  expect(added.json()).toMatchObject({ batch: { needsReview: false } });
  expect((await write({ count: 0, expectedReturnedCount: 0, markedDisabledInLock: true,
    expectedRoomLinkIds: batch.rooms.map(link => link.linkId) }, '/' + batch.id + '/returns')).json())
    .toMatchObject({ code: 'LEDGER_ROOMS_STALE' });
  expect((await write({ action: 'add', rooms: [await room()], registerOnly: true }, path)).json())
    .toMatchObject({ batch: { needsReview: true } });
  expect((await create({ ...input(), registerOnly: true })).needsReview).toBe(false);
});

it.each(['create', 'add'])('KEY-10 %s 设备楼栋拒绝人工占房，离线补登标记并审计', async action => {
  const target = await room();
  const db = app.runtime.db;
  const mapped = await db.updateTable('room').set({ lock_code: target.roomId }).where('id', '=', target.roomId)
    .returning('building_id').executeTakeFirstOrThrow();
  await db.updateTable('building').set({ key_mode: 'DEVICE' }).where('id', '=', mapped.building_id).execute();
  const path = action === 'create' ? '' : '/' + (await create(input())).id + '/rooms';
  const payload = path ? { action: 'add', rooms: [target] } : input(target);
  const denied = await write(payload, path);
  expect(denied.statusCode).toBe(409);
  expect(denied.json()).toMatchObject({ details: { issues: [{ message: '设备模式楼栋请走设备制卡' }] } });
  const accepted = await write({ ...payload, manualFallback: true }, path);
  const { batch } = CardBatchResponseSchema.parse(accepted.json());
  expect(batch.manualFallback).toBe(true);
  expect(batch.rooms[0]!.stayId).not.toBeNull();
  expect(await audit('card_batch', batch.id)).toContainEqual(expect.objectContaining({
    before_after: expect.objectContaining({ manualFallback: true }),
  }));
});

it.each([0,3])('LED-04 已收 %i 张可仅登记注销，原键重试不增收', async count => {
  const batch = await create(input());
  const path = '/' + batch.id + '/returns', key = randomUUID();
  if (count) expect((await write({ count, expectedReturnedCount: 0 }, path)).statusCode).toBe(200);
  expect((await write({ count: 0, expectedReturnedCount: count }, path)).statusCode).toBe(400);
  const payload = { count: 0, expectedReturnedCount: count, markedDisabledInLock: true };
  const result = await write(payload, path, key);
  expect(result.json()).toMatchObject({ batch: { returnedCount: count, markedDisabledInLock: true } });
  expect((await write(payload, path, key)).json()).toEqual(result.json());
});

it('LED-04 KEY-09 另一桌先加房，旧清单不能整批注销、收卡或离店', async () => {
  const batch = await create(input(await room())), extra = await room();
  const path = '/' + batch.id + '/returns', key = randomUUID();
  const original = batch.rooms[0]!;
  const payload = { count: 1, expectedReturnedCount: 0, markedDisabledInLock: true, expectedRoomLinkIds: [original.linkId],
    confirmDeparture: true, departureLinkIds: [original.linkId], expectedStayVersions: versions(original) };
  const added = await write({ action: 'add', rooms: [extra], registerOnly: true }, '/' + batch.id + '/rooms', randomUUID(), admin);
  const current = CardBatchResponseSchema.parse(added.json()).batch;
  const denied = await write(payload, path, key);
  expect(denied.statusCode).toBe(409);
  expect(denied.json()).toMatchObject({ code: 'LEDGER_ROOMS_STALE', message: expect.stringContaining('核对全部房间') });
  expect((await write({ count: 0, expectedReturnedCount: 0, markedDisabledInLock: true }, path)).json())
    .toMatchObject({ code: 'LEDGER_ROOMS_STALE' });
  expect((await list({ batchId: batch.id })).items[0]).toMatchObject({
    returnedCount: 0, markedDisabledInLock: false, rooms: expect.arrayContaining([expect.objectContaining({ canDepart: true })]),
  });
  expect(await app.runtime.db.selectFrom('task').select('id').where('room_id', '=', original.roomId).execute()).toEqual([]);
  expect((await write(input(extra))).json()).toMatchObject({ code: 'CARD_RISK_CONFIRMATION_REQUIRED' });
  const refreshed = { ...payload, expectedRoomLinkIds: current.rooms.map(room => room.linkId).reverse() };
  expect((await write(refreshed, path, key)).json()).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  expect((await write(refreshed, path)).json()).toMatchObject({
    batch: { returnedCount: 1, markedDisabledInLock: true }, departedRooms: [{ linkId: original.linkId }],
  });
  expect((await write(payload, path, key)).json()).toEqual(denied.json());
});

it('LED-04 KEY-09 先注销后加房，原键重放返回旧回执，新房仍提示风险', async () => {
  const batch = await create(input(await room())), extra = await room();
  const path = '/' + batch.id + '/returns', key = randomUUID();
  const payload = { count: 0, expectedReturnedCount: 0, markedDisabledInLock: true,
    expectedRoomLinkIds: batch.rooms.map(room => room.linkId) };
  const confirmed = await write(payload, path, key);
  expect(confirmed.json()).toMatchObject({ batch: { markedDisabledInLock: true } });
  const added = await write({ action: 'add', rooms: [extra], registerOnly: true }, '/' + batch.id + '/rooms', randomUUID(), admin);
  expect(added.json()).toMatchObject({ batch: { markedDisabledInLock: false } });
  expect((await write(payload, path, key)).json()).toEqual(confirmed.json());
  expect((await write(payload, path)).json()).toMatchObject({ code: 'LEDGER_ROOMS_STALE' });
  expect((await write(input(extra))).json()).toMatchObject({ code: 'CARD_RISK_CONFIRMATION_REQUIRED', details: { cardRisk: {
    rooms: [{ batches: [{ batchId: batch.id, outstanding: 3 }] }],
  } } });
});

async function stayVersions(stayId: string) {
  return app.runtime.db.selectFrom('room_stay as s').innerJoin('reservation as r', 'r.id', 's.reservation_id')
    .select(['s.version as expectedStayVersion', 'r.version as expectedVersion']).where('s.id', '=', stayId).executeTakeFirstOrThrow();
}

it.each(['unused', 'check-out'])('STAY-05 KEY-09 原入口 %s 按房确认未收卡，释放后重新分配仍查批次风险', async action => {
  const target = await room();
  const batch = await create(input(target));
  const { stayId, reservationId } = batch.rooms[0]!;
  const { expectedVersion, expectedStayVersion } = await stayVersions(stayId!);
  const path = 'reservations/' + reservationId + '/stays/' + (action === 'unused' ? stayId + '/unused' : 'check-out');
  const payload = (confirmed: boolean) => {
    const proof = confirmed ? { confirmRoomCardsCleared: true } : {};
    return action === 'unused' ? { expectedVersion, expectedStayVersion, reason: '合成未使用', ...proof }
      : { expectedVersion, occurrence: { kind: 'NOW' }, selections: [
        { stayId, expectedStayVersion, scope: 'ROOM', returnCardIds: [], capacityDisposition: 'RELEASE', ...proof },
      ] };
  };
  const key = randomUUID();
  expect((await post(path, payload(false), key)).json()).toMatchObject({
    code: 'CARD_RETURN_REQUIRED', details: { batches: [{ stayId, outstanding: 3 }] },
  });
  expect((await post(path, { ...payload(true), expectedVersion: expectedVersion + 1 }, key)).json())
    .toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  const accepted = await post(path, payload(true), key);
  expect(accepted.statusCode, accepted.body).toBe(200);
  expect((await post(path, payload(false), key)).json()).toEqual(accepted.json());
  const db = app.runtime.db;
  const events = await db.selectFrom('audit_event').select('before_after').where('entity_id', '=', reservationId!).execute();
  expect(events).toContainEqual({ before_after: expect.objectContaining({ confirmRoomCardsCleared: true, confirmedRoomIds: [target.roomId] }) });
  const data = input(target), riskKey = randomUUID();
  const warning = await write(data, '', riskKey);
  expect(warning.json()).toMatchObject({ code: 'CARD_RISK_CONFIRMATION_REQUIRED', details: { cardRisk: {
    rooms: [{ batches: [{ batchId: batch.id, outstanding: 3, recipientName: batch.recipientName }] }],
  } } });
  if (action === 'unused') {
    const snapshot = warning.json<{details:{cardRisk:{snapshot:string}}}>().details.cardRisk.snapshot;
    await write({ count: 1, expectedReturnedCount: 0 }, '/' + batch.id + '/returns');
    const stale = await write({ ...data, confirmCardRisk: { snapshot, confirmed: true } }, '', riskKey);
    expect(stale.json()).toMatchObject({ code: 'CARD_RISK_CONFIRMATION_STALE' });
    await write({ count: 0, expectedReturnedCount: 1, markedDisabledInLock: true,
      expectedRoomLinkIds: batch.rooms.map(room => room.linkId) }, '/' + batch.id + '/returns');
    expect((await create(data)).rooms[0]!.stayId).not.toBeNull();
  }
});

it('STAY-02 同批多房确认只对所选房间有效，换房也不能绕过', async () => {
  const batch = await create(input(await room(), await room()));
  const first = batch.rooms[0]!, second = batch.rooms[1]!;
  const base = 'reservations/' + first.reservationId + '/stays/';
  const versions = await stayVersions(first.stayId!);
  const move = await post(base + first.stayId + '/move', {
    ...versions, scope: 'ROOM', occurrence: { kind: 'NOW' }, reason: '合成换房',
    targetStayId: randomUUID(), targetRoomId: (await room()).roomId, targetRoomVersion: 1,
    allocationMode: 'EXCLUSIVE', targetManualCards: [],
  });
  expect(move.json()).toMatchObject({ code: 'CARD_RETURN_REQUIRED' });
  const departure = {
    expectedVersion: versions.expectedVersion, occurrence: { kind: 'NOW' },
    selections: batch.rooms.map((r,i) => ({
      stayId: r.stayId, expectedStayVersion: versions.expectedStayVersion, scope: 'ROOM',
      returnCardIds: [], capacityDisposition: 'RELEASE', ...(i === 0 ? { confirmRoomCardsCleared: true } : {}),
    })),
  };
  expect((await post(base + 'check-out', departure)).json()).toMatchObject({
    code: 'CARD_RETURN_REQUIRED', details: { batches: [{ roomId: second.roomId }] },
  });
  expect((await write({ count: batch.cardCount, expectedReturnedCount: batch.returnedCount }, '/' + batch.id + '/returns')).statusCode).toBe(200);
  const result = await post(base + 'check-out', departure);
  expect(result.statusCode, result.body).toBe(200);
});

async function oldCard(roomId: string, number: string, state: 'ISSUED' | 'LOST' = 'LOST') {
  const id = randomUUID(), reservationId = randomUUID(), stayId = randomUUID();
  const day = (n: number) => businessDateAt(new Date(Date.now() + n * 86400000));
  const during = '[' + day(-4) + ',' + day(-2) + ')';
  await app.runtime.db.transaction().execute(async db => {
    await db.insertInto('reservation').values({ id: reservationId, reference: reservationId, source: 'FRONT_DESK', mode: 'ROOM_BLOCK', during }).execute();
    await db.insertInto('room_stay').values({ id: stayId, reservation_id: reservationId, room_id: roomId, during,
      exclusive: true, gender_key: 'MALE', status: 'CHECKED_OUT',
      actual_check_in_at: new Date(Date.now() - 4 * 86400000), actual_check_out_at: new Date(Date.now() - 2 * 86400000) }).execute();
    await db.insertInto('key_card').values({ id, room_stay_id: stayId, room_id: roomId, source: 'MANUAL', issue_kind: 'NEW',
      state, printed_card_number: 'NO.' + number, valid: '[' + day(-4) + 'T00:00:00+08:00,' + day(2) + 'T12:00:00+08:00)' }).execute();
  });
  return id;
}

it.each(['create', 'add'])('KEY-09 INV-G %s 逐卡风险同键确认只生成一段且保留快照', async action => {
  const target = await room();
  const id = await oldCard(target.roomId, action === 'create' ? '968011' : '968012');
  const path = action === 'create' ? '' : '/' + (await create(input())).id + '/rooms';
  const payload = path ? { action: 'add', rooms: [target] } : input(target);
  const key = randomUUID();
  const warning = await write(payload, path, key);
  expect(warning.json()).toMatchObject({ code: 'CARD_RISK_CONFIRMATION_REQUIRED',
    details: { cardRisk: { rooms: [{ cards: [{ id }] }] } } });
  const snapshot = warning.json<{details:{cardRisk:{snapshot:string}}}>().details.cardRisk.snapshot;
  const confirmed = { ...payload, confirmCardRisk: { snapshot, confirmed: true } };
  expect((await write({ ...confirmed, manualFallback: true }, path, key)).json()).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  const results = await Promise.all([write(confirmed, path, key), write(confirmed, path, key)]);
  expect(results[0].statusCode, results[0].body).toBe(path ? 200 : 201);
  expect(results[1].json()).toEqual(results[0].json());
  const batch = CardBatchResponseSchema.parse(results[0].json()).batch;
  const db = app.runtime.db;
  expect(await db.selectFrom('room_stay').select('id').where('room_id', '=', target.roomId)
    .where('active', '=', true).execute()).toEqual([{ id: batch.rooms[0]!.stayId }]);
  const events = await db.selectFrom('audit_event').select('before_after').where('entity_id', '=', batch.id).execute();
  expect(events.filter(e => JSON.stringify(e.before_after).includes(snapshot))).toHaveLength(1);
});

it('KEY-02 并发跨批次查重，分次收回后仍占用卡面号，收齐允许重用', async () => {
  const a = await room(), b = await room();
  const results = await Promise.all([
    write({ ...input(a), cardNumbers: ['968021'] }),
    write({ ...input(b), cardNumbers: ['NO.968021'] }, '', randomUUID(), admin),
  ]);
  expect(results.map(r => r.statusCode).sort()).toEqual([201,409]);
  const batch = CardBatchResponseSchema.parse(results.find(r => r.statusCode === 201)!.json()).batch;
  expect(results.find(r => r.statusCode === 409)!.json()).toMatchObject({ code: 'CARD_IDENTITY_CONFLICT',
    details: { batchId: batch.id, rooms: [{ roomId: batch.rooms[0]!.roomId }] } });
  const path = '/' + batch.id + '/returns', next = { ...input(), cardNumbers: ['968021'] };
  await write({ count: 1, expectedReturnedCount: 0 }, path);
  expect((await write(next)).statusCode).toBe(409);
  await write({ count: 2, expectedReturnedCount: 1 }, path);
  expect((await write(next)).statusCode).toBe(201);
});

it.each(['ISSUED', 'LOST'] as const)('KEY-02 台账拒绝已在逐卡表 %s 的号码', async state => {
  const target = await room(), number = state === 'ISSUED' ? '968022' : '968023';
  const cardId = await oldCard(target.roomId, number, state);
  const duplicate = await write({ ...input(await room()), cardNumbers: [number] });
  expect(duplicate.json()).toMatchObject({ code: 'CARD_IDENTITY_CONFLICT',
    details: { cardId, roomId: target.roomId, roomNumber: syntheticLabel(target.roomId) } });
});

it('KEY-02 逐卡登记也拒绝其他批次未收完的卡面号', async () => {
  const owner = await create({ ...input(await room()), cardNumbers: ['968024'] });
  const batch = await create(input(await room()));
  const { stayId, reservationId } = batch.rooms[0]!;
  const result = await post('reservations/' + reservationId + '/stays/' + stayId + '/manual-cards', {
    ...await stayVersions(stayId!), occurrence: { kind: 'NOW' }, cards: [{
      printedCardNumber: '968024', issueKind: 'NEW', confirmedPrepared: true, replacesCardId: null,
      validFrom: new Date().toISOString(), validUntil: new Date(Date.now() + 3600000).toISOString(),
    }],
  });
  expect(result.json()).toMatchObject({ code: 'CARD_IDENTITY_CONFLICT', details: { batchId: owner.id } });
});


it.each(['seal-first', 'confirm-first'] as const)('INV-G LED-04 台账确认回执恢复顺序 %s', async order => {
  const target = await room();
  await create({ ...input(target), registerOnly: true });
  const data = input(target), key = randomUUID();
  const warning = await write(data, '', key);
  expect(warning.statusCode).toBe(409);
  expect(warning.json()).toMatchObject({ code: 'CARD_RISK_CONFIRMATION_REQUIRED' });
  const snapshot = warning.json<{ details: { cardRisk: { snapshot: string } } }>().details.cardRisk.snapshot;
  const confirmed = { ...data, confirmCardRisk: { snapshot, confirmed: true } };
  const seal = () => app.app.inject({
    method: 'POST', url: '/api/reservation-operations/' + key + '/abandon-card',
    headers: { origin, ...front, 'idempotency-key': key }, payload: {},
  });

  if (order === 'confirm-first') {
    const saved = await write(confirmed, '', key);
    expect(saved.statusCode, saved.body).toBe(201);
    expect((await seal()).json()).toEqual({ state: 'COMPLETED', status: 201, body: saved.json() });
  } else {
    expect((await seal()).json()).toMatchObject({
      state: 'COMPLETED', status: 409, body: { code: 'OPERATION_ABANDONED' },
    });
    const late = await write(confirmed, '', key);
    expect(late.statusCode).toBe(409);
    expect(late.json()).toMatchObject({ code: 'OPERATION_ABANDONED' });
    expect((await write({ ...confirmed, recipientName: '合成封存后迟到登记' }, '', key)).json())
      .toMatchObject({ code: 'OPERATION_ABANDONED' });
    expect((await list({ q: data.recipientName, status: 'all' })).total).toBe(0);
  }
});
