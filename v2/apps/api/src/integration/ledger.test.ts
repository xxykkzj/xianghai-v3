import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { CardBatchListSchema, CardBatchResponseSchema, OperationReceiptSchema } from '@hms/contracts';
import { businessDateAt, ledgerStayRange } from '@hms/domain';
import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { createDevelopmentApplication } from '../dev-application.js';
import { integrationPersonalDataConfig } from './personal-data-test-config.js';

const origin = 'http://127.0.0.1:5173';
const url = '/api/card-batches';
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
    developmentKey: 'synthetic-ledger-session-key-32-bytes', personalData: integrationPersonalDataConfig() });
  front = await login(2);
  admin = await login(1);
});
afterAll(async () => { await app?.close(); });

function write(payload: object, path = '', key: string = randomUUID(), session = front) {
  return app.app.inject({ method: path.endsWith('/rooms') ? 'PATCH' : 'POST', url: url + path, payload,
    headers: { origin, ...session, 'idempotency-key': key } });
}
async function list(query: Record<string, string>) {
  const result = await app.app.inject({ url: url + '?' + new URLSearchParams(query).toString(), headers: front });
  expect(result.statusCode, result.body).toBe(200);
  return CardBatchListSchema.parse(result.json());
}
async function room(gender: 'MALE' | 'FEMALE' = 'MALE') {
  const building = randomUUID(), floor = randomUUID(), type = randomUUID(), roomId = randomUUID();
  await app.runtime.db.transaction().execute(async db => {
    await db.insertInto('building').values({ id: building, name: syntheticLabel(building), key_mode: 'MANUAL' }).execute();
    await db.insertInto('floor').values({ id: floor, building_id: building, name: syntheticLabel(floor) }).execute();
    await db.insertInto('room_type').values({ id: type, name: syntheticLabel(type), default_bed_count: 2, gender_policy: gender }).execute();
    await db.insertInto('room').values({ id: roomId, building_id: building, floor_id: floor, room_type_id: type,
      number: syntheticLabel(roomId), kind: 'GUEST' }).execute();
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

it('LED-01 LED-02 一批多间，空名单整房占床，支持按房搜索，无逐卡操作', async () => {
  const data = input(await room(), await room('FEMALE'));
  const batch = await create({ ...data, cardNumbers: ['31', null] });
  expect(batch).toMatchObject({ headcount: null, cardNumbers: ['NO.000031', null], status: 'in_use', needsReview: false });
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
});

it('LED-04 分次收回并发不超量，收齐不自动注销、退房或清扫', async () => {
  const batch = await create(input(await room()));
  const path = '/' + batch.id + '/returns', key = randomUUID();
  const first = await write({ count: 1 }, path, key);
  expect(first.json()).toMatchObject({ batch: { returnedCount: 1, markedDisabledInLock: false } });
  const results = await Promise.all([write({ count: 2 },path), write({ count: 2 },path,randomUUID(),admin)]);
  expect(results.map(r => r.statusCode).sort()).toEqual([200,409]);
  expect((await write({ count: 1 }, path, key)).json()).toEqual(first.json());
  expect((await list({ q: batch.recipientName })).total).toBe(0);
  expect((await list({ q: batch.recipientName, status: 'returned' })).items[0]).toMatchObject({ returnedCount: 3, markedDisabledInLock: false });
  const link = batch.rooms[0]!;
  expect((await audit('card_batch', batch.id)).map(e => e.action)).toEqual([
    'reservation.ledger.created', 'reservation.ledger.returned', 'reservation.ledger.returned',
  ]);
  expect(await app.runtime.db.selectFrom('room_stay').select('status').where('id','=',link.stayId!).executeTakeFirst()).toEqual({status:'IN_HOUSE'});
  expect(await app.runtime.db.selectFrom('task').select('id').where('room_id','=',link.roomId).execute()).toEqual([]);
});

it('LED-03 无房团队按到期日、用途、逾期和团队分页，注销与数量独立', async () => {
  const teamName = syntheticLabel(randomUUID());
  const data = { ...input(), teamName, expiresOn: '2020-02-29' };
  const first = await create(data);
  await create({ ...data, recipientName: syntheticLabel(randomUUID()) });
  expect(first).toMatchObject({ rooms: [], needsReview: false, status: 'overdue' });
  const query = { q: teamName, status: 'overdue', purpose: 'GUEST', expiresFrom: data.expiresOn, expiresTo: data.expiresOn, pageSize: '1' };
  expect(await list({ ...query, page: '2' })).toMatchObject({ total: 2, items: [first] });
  expect((await list({ ...query, purpose: 'VISITOR' })).total).toBe(0);
  expect((await list({ q: teamName })).total).toBe(2);
  const response = await write({ count: 1, markedDisabledInLock: true }, '/' + first.id + '/returns');
  expect(response.json()).toMatchObject({ batch: { returnedCount: 1, markedDisabledInLock: true, status: 'overdue' } });
});

it('LED-02 加房检查性别和清扫，失败整批回滚，移除保留原因并释放床位', async () => {
  const free = await room(), dirty = await room('FEMALE');
  const batch = await create(input());
  const path = '/' + batch.id + '/rooms';
  const rejected = await write({ action: 'add', rooms: [{ ...dirty, gender: 'MALE' }] }, path);
  expect(rejected.json()).toMatchObject({ code: 'ALLOCATION_GENDER' });
  const db = app.runtime.db;
  await db.insertInto('task').values({ id: randomUUID(), room_id: dirty.roomId, type: 'CLEANING' }).execute();
  const blocked = await write({ action: 'add', rooms: [free,dirty] }, path);
  expect(blocked.json()).toMatchObject({ code: 'STAY_CLEANING_REQUIRED', details: { issues: [{roomNumber: syntheticLabel(dirty.roomId)}] } });
  const added = await write({ action: 'add', rooms: [free] }, path);
  const link = CardBatchResponseSchema.parse(added.json()).batch.rooms[0]!;
  const removal = { action: 'remove', linkId: link.linkId, reason: '合成误录未使用' };
  expect((await write(removal, path)).json()).toMatchObject({ batch: { rooms: [] } });
  expect((await audit('room', free.roomId)).filter(e => e.entity_id === batch.id).map(e => e.action))
    .toEqual(['reservation.ledger.rooms', 'reservation.ledger.rooms']);
  expect(await db.selectFrom('card_batch_room').selectAll().where('id','=',link.linkId).executeTakeFirst())
    .toMatchObject({ removal_reason: removal.reason, removed_at: expect.any(Date), stay_id: link.stayId });
  expect((await create(input(free))).rooms[0]!.stayId).not.toBe(link.stayId);
});
