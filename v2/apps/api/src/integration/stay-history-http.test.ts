import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CardBatchResponseSchema, StayHistoryResponseSchema } from '@hms/contracts';
import { businessDateAt } from '@hms/domain';
import { moveStay } from '../stay-amendments.js';
import { markUnusedStay } from '../stay-operations.js';
import { actor, checkin, command, current, fixture, handle, later, occurrence } from './stay-test-fixtures.js';
import { origin, staff, teamFixture } from './team-test-fixtures.js';

const path = '/people/stay-history/search';
let api: Awaited<ReturnType<typeof teamFixture>>;
beforeAll(async () => { api = await teamFixture(); });
afterAll(async () => { await api?.app.close(); });

async function search(payload: object) {
  const reply = await api.write(path, payload);
  expect(reply.statusCode, reply.body).toBe(200);
  expect(reply.headers['cache-control']).toBe('no-store');
  return StayHistoryResponseSchema.parse(reply.json());
}

it('LED-05 拒绝保洁、无 CSRF 和岗位已撤销的请求，空查询无结果', async () => {
  expect((await api.write(path, { q: '合成历史' }, api.cleaner)).statusCode).toBe(403);
  const noCsrf = await api.app.app.inject({ method: 'POST', url: '/api' + path,
    headers: { cookie: api.front.cookie, origin, 'idempotency-key': randomUUID() }, payload: { q: '合成历史' } });
  expect(noCsrf.json()).toMatchObject({ code: 'CSRF_INVALID' });
  expect(await search({ q: '  ' })).toMatchObject({ recognized: 'none', rooms: [], people: [], items: [], nextCursor: null });
  expect((await api.write(path, { q: '合成历史', after: 'bad-cursor' })).statusCode).toBe(400);

  const access = '/staff/' + staff.front + '/access';
  try {
    const revoked = await api.write(access, { enabled: true, roles: ['HOUSEKEEPING'] }, api.admin, 'PUT');
    expect(revoked.statusCode, revoked.body).toBe(200);
    expect((await api.write(path, { q: '合成历史' })).statusCode).toBe(403);
  } finally {
    const restored = await api.write(access, { enabled: true, roles: ['FRONT_DESK'] }, api.admin, 'PUT');
    expect(restored.statusCode, restored.body).toBe(200);
  }
});

async function makeRoom(f: Awaited<ReturnType<typeof fixture>>, number: string) {
  const roomId = randomUUID();
  await command(async db => {
    const ref = await db.selectFrom('room').selectAll().where('id', '=', f.room).executeTakeFirstOrThrow();
    await db.insertInto('room').values({ id: roomId, building_id: ref.building_id, floor_id: ref.floor_id,
      room_type_id: ref.room_type_id, number, kind: 'GUEST' }).execute();
    await db.insertInto('bed').values({ id: randomUUID(), room_id: roomId, label: '合成床' }).execute();
  });
  return roomId;
}

it('LED-05 真实入住人换房前后均可查，模糊姓名、脱敏、游标与北京日期', async () => {
  const f = await fixture();
  const guest = f.occupants[0]!;
  const name = '合成换房客' + randomUUID().slice(0, 8);
  const phone = '13800001234';
  const maskedDocument = '110101********1234';
  await handle.db.updateTable('reservation_member')
    .set({ name_snapshot: name, phone_snapshot: phone, document_type_snapshot: 'CN_ID', document_masked_snapshot: maskedDocument })
    .where('id', '=', guest.member).execute();
  await checkin(f, [guest.id]);
  const r = await current(f.id);
  const targetRoomId = await makeRoom(f, '0201'), targetStayId = randomUUID();
  await command(db => moveStay(db, f.id, f.stay, actor, {
    expectedVersion: r.version, expectedStayVersion: r.stays[0]!.version, scope: 'PEOPLE', occupantIds: [guest.id],
    targetStayId, targetRoomId, targetRoomVersion: 1, allocationMode: 'SHARED', reason: '合成入住历史换房',
    occurrence, targetManualCards: [],
  }, later));

  const body = { q: name.slice(0, -2), mode: 'person', limit: 1, from: '2099-06-01', to: '2099-06-01' };
  const first = await search(body);
  expect(first).toMatchObject({ recognized: 'person', counts: { stay: 2, card_only: 0 },
    people: [{ id: guest.person, maskedPhone: '138****1234', maskedDocument }],
    items: [{ person: { id: guest.person, name, maskedPhone: '138****1234', maskedDocument },
      room: { number: '0201' }, stay: { id: targetStayId }, move: { previousOccupantId: guest.id, previousStayId: f.stay },
      actualCheckInAt: later.toISOString(), actualCheckOutAt: null }] });
  expect(first.nextCursor).toBeTruthy();
  const next = await search({ ...body, after: first.nextCursor });
  expect(next).toMatchObject({ counts: { stay: 2 }, nextCursor: null,
    items: [{ stay: { id: f.stay }, status: 'MOVED', move: { nextStayIds: [targetStayId] }, actualCheckOutAt: later.toISOString() }] });
  expect(next.items[0]?.id).not.toBe(first.items[0]?.id);
  expect(JSON.stringify([first, next])).not.toContain(phone);
  expect((await search({ roomId: f.room })).items.map(row => row.person?.id)).toEqual([guest.person]);
  expect((await search({ personId: guest.person })).items).toHaveLength(2);
  const audits = await handle.db.selectFrom('audit_event').select('before_after').where('action', '=', 'people.stay_history.searched').execute();
  expect(audits.length).toBeGreaterThan(0);
  expect(JSON.stringify(audits)).not.toContain(name.slice(0, -2));
  expect(JSON.stringify(audits)).not.toContain(phone);
});

it('LED-05 保留无卡无登记住宿和团队房间，排除更正未使用及仅预订', async () => {
  const unregistered = await fixture(false, 'ROOM_BLOCK');
  await checkin(unregistered);
  expect((await search({ roomId: unregistered.room })).items).toMatchObject([{
    kind: 'stay', person: null, batch: null, cards: [], stay: { id: unregistered.stay }, reservation: { mode: 'ROOM_BLOCK' },
    actualCheckInAt: expect.any(String),
  }]);
  const team = await fixture(false, 'ROOM_BLOCK');
  await checkin(team);
  const rosterName = '合成未分房名单' + randomUUID().slice(0, 8);
  const personId = randomUUID();
  await handle.db.transaction().execute(async db => {
    await db.updateTable('reservation').set({ source: 'TEAM' }).where('id', '=', team.id).execute();
    await db.insertInto('person').values({ id: personId, name: rosterName, gender: 'MALE' }).execute();
    await db.insertInto('reservation_member').values({ id: randomUUID(), reservation_id: team.id, person_id: personId,
      name_snapshot: rosterName, gender_snapshot: 'MALE', during: '[2099-06-01,2099-06-04)' }).execute();
  });
  expect((await search({ q: rosterName })).items).toEqual([]);
  expect((await search({ roomId: team.room })).items[0]).toMatchObject({ person: null, stay: { id: team.stay } });

  const corrected = await fixture();
  await checkin(corrected);
  const order = await current(corrected.id);
  await command(db => markUnusedStay(db, corrected.id, corrected.stay, actor,
    { expectedVersion: order.version, reason: '合成未使用更正' }, later));
  expect((await search({ roomId: corrected.room })).items).toEqual([]);
  expect((await search({ personId: corrected.occupants[0]!.person })).items).toEqual([]);
  const reserved = await fixture(false, 'ROOM_BLOCK');
  expect((await search({ roomId: reserved.room })).items).toEqual([]);
});

it('LED-02 LED-05 同号房间可按楼栋缩小范围，领卡批次和实际入住按关联区分', async () => {
  const f = await fixture(false, 'ROOM_BLOCK', 'MANUAL');
  const suffix = randomUUID().slice(0, 8);
  const building = '合成东楼' + suffix;
  const buildingWithSlash = '合成东/楼' + suffix;
  const sameNumber = await fixture(false, 'ROOM_BLOCK');
  await handle.db.transaction().execute(async db => {
    await db.updateTable('building').set({ name: building }).where('id', '=', f.building).execute();
    await db.updateTable('building').set({ name: buildingWithSlash }).where('id', '=', sameNumber.building).execute();
    await db.updateTable('room').set({ number: '0102' }).where('id', '=', sameNumber.room).execute();
  });
  const roomId = await makeRoom(f, '0102');
  const prefixRoomId = await makeRoom(f, '01020');
  const roomIdWithSlash = await makeRoom(f, '01/02');
  const recipientName = '合成领卡/' + suffix;
  const payload = { recipientName, cardCount: 2, expiresOn: businessDateAt(new Date(Date.now() + 86_400_000)),
    purpose: 'GUEST', rooms: [{ roomId, gender: 'MALE' }], cardNumbers: ['31'] };
  const actualReply = await api.write('/card-batches', payload);
  expect(actualReply.statusCode, actualReply.body).toBe(201);
  const actual = CardBatchResponseSchema.parse(actualReply.json()).batch;
  const onlyReply = await api.write('/card-batches', { ...payload, cardNumbers: [], registerOnly: true });
  expect(onlyReply.statusCode, onlyReply.body).toBe(201);
  const only = CardBatchResponseSchema.parse(onlyReply.json()).batch;

  const result = await search({ roomId });
  expect(result.counts).toEqual({ stay: 1, card_only: 1, other: 0 });
  expect(result.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'stay', person: null, batch: expect.objectContaining({ id: actual.id, cardNumbers: ['NO.000031'] }),
      stay: expect.objectContaining({ id: actual.rooms[0]?.stayId }), actualCheckInAt: actual.issuedAt }),
    expect.objectContaining({ kind: 'card_only', person: null, batch: expect.objectContaining({ id: only.id, needsReview: true }),
      stay: null, reservation: null, actualCheckInAt: null, actualCheckOutAt: null }),
  ]));
  for (const separator of [' ', '/', '／']) {
    expect(await search({ q: building + separator + '0102' })).toEqual(result);
  }
  const bare = (await search({ q: '0102', mode: 'room' })).rooms.map(room => room.id);
  expect(bare).toEqual(expect.arrayContaining([roomId, sameNumber.room]));
  expect(bare).not.toContain(prefixRoomId);
  expect((await search({ q: building + '/010' })).rooms.map(room => room.id).sort())
    .toEqual([roomId, prefixRoomId].sort());
  expect((await search({ q: buildingWithSlash + '/0102' })).rooms).toMatchObject([{ id: sameNumber.room }]);
  expect((await search({ q: building + '/01/02' })).rooms).toMatchObject([{ id: roomIdWithSlash }]);
  for (const q of ['/', ' ／ ']) {
    expect(await search({ q, mode: 'room' })).toMatchObject({ recognized: 'none', rooms: [], items: [] });
  }
  expect(await search({ q: '/' })).toMatchObject({ recognized: 'person', rooms: [] });
  expect(await search({ q: '/', roomId })).toEqual(result);

  const filtered = await search({ q: recipientName, kind: 'card_only' });
  expect(filtered.items.map(row => row.batch?.id)).toEqual([only.id]);
  expect(filtered.counts).toEqual(result.counts);
  expect((await search({ q: recipientName.replace('/', ''), mode: 'person' })).items).toEqual([]);
});
