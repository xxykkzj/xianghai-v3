import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { createHash, randomUUID } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { sql, type KyselyPlugin } from 'kysely';
import { createSyntheticInventoryWorkbook } from '../../../../packages/domain/test/helpers/inventory-workbook.js';
import { FloorRoomsResponseSchema, FloorResponseSchema, FloorsResponseSchema, RoomOptionsResponseSchema, RoomResponseSchema } from '@hms/contracts';
import { syntheticPlanPng } from '../../../../test/helpers/synthetic-png.js';
import { parseInventoryWorkbook } from '@hms/domain/server';
import type { InventoryActivity } from '../inventory-facts.js';
import { createDevelopmentApplication } from '../dev-application.js';
import { InventoryController } from '../inventory-controller.js';
import { reservationInventoryFacts } from '../reservation-inventory-facts.js';
const origin = 'http://127.0.0.1:5173';
const ids = { admin: '00000000-0000-4000-8000-000000000001', front: '00000000-0000-4000-8000-000000000002', cleaner: '00000000-0000-4000-8000-000000000003', pending: '00000000-0000-4000-8000-000000000004' };
let app: Awaited<ReturnType<typeof createDevelopmentApplication>>;
type Identity = { cookie: string; csrf: string };
type Entity = { id: string; version: number };
let admin: Identity;
const activityFacts = new Map<string, InventoryActivity>();
async function login(staffId: string): Promise<Identity> {
  const response = await app.app.inject({ method: 'POST', url: '/api/dev/login', headers: { origin, 'idempotency-key': randomUUID() }, payload: { staffId } });
  expect(response.statusCode).toBe(201);
  return { cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join('; '), csrf: response.json<{ csrfToken: string }>().csrfToken };
}
function write(url: string, payload: object, identity = admin, method: 'POST' | 'PUT' = 'POST', key = randomUUID()) {
  return app.app.inject({ method, url: `/api${url}`, payload, headers: { cookie: identity.cookie, origin, 'x-csrf-token': identity.csrf, 'idempotency-key': key } });
}
function read(url: string, identity = admin) { return app.app.inject({ url: `/api${url}`, headers: { cookie: identity.cookie } }); }
async function fixture() {
  const suffix = randomUUID().slice(0, 8);
  const buildingResponse = await write('/buildings', { name: `合成楼${suffix}`, keyMode: 'MANUAL' });
  expect(buildingResponse.statusCode, buildingResponse.body).toBe(201);
  const building = buildingResponse.json<{ building: Entity }>().building;
  const floorResponse = await write('/floors', { buildingId: building.id, name: '一层', sortOrder: 1 });
  expect(floorResponse.statusCode, floorResponse.body).toBe(201);
  const floor = floorResponse.json<{ floor: Entity }>().floor;
  const typeResponse = await write('/room-types', { name: `合成双人间${suffix}`, defaultBedCount: 2, genderPolicy: 'ANY', referencePriceCents: null });
  expect(typeResponse.statusCode, typeResponse.body).toBe(201);
  const roomType = typeResponse.json<{ roomType: Entity }>().roomType;
  const roomInput = { buildingId: building.id, floorId: floor.id, number: '101', kind: 'GUEST', roomTypeId: roomType.id, genderPolicyOverride: null, lockCode: null, tags: ['合成数据'], position: null };
  const roomResponse = await write('/rooms', roomInput);
  expect(roomResponse.statusCode, roomResponse.body).toBe(201);
  return { building, floor, roomType, room: roomResponse.json<{ room: Entity & { beds: { id: string; label: string }[] } }>().room, roomInput };
}
async function workbook(f: Awaited<ReturnType<typeof fixture>>, numbers: string[]) {
  const building = await app.runtime.db.selectFrom('building').select('name').where('id', '=', f.building.id).executeTakeFirstOrThrow();
  const type = await app.runtime.db.selectFrom('room_type').select('name').where('id', '=', f.roomType.id).executeTakeFirstOrThrow();
  const bytes = await createSyntheticInventoryWorkbook(numbers.map((number) => ({ buildingName: building.name, floorName: '一层', roomTypeName: type.name, number, kind: 'GUEST', bedCount: null, genderPolicyOverride: null, lockCode: null, tags: ['合成导入'], position: null })));
  return { filename: '合成房源.xlsx', contentBase64: Buffer.from(bytes).toString('base64') };
}
beforeAll(async () => {
  app = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: false, developmentKey: 'synthetic-inventory-only-key-at-least-32-bytes', inventoryFacts: async () => activityFacts });
  admin = await login(ids.admin);
});
afterAll(async () => { await app?.close(); });
describe('inventory through real PostgreSQL and authenticated HTTP', () => {
  it('INV-01 INV-05 LED-01：增加楼层后楼层列表保留图纸和顺序，登记选房查询次数不增加', async () => {
    const buildingResponse = await write('/buildings', { name: `合成批量楼层${syntheticLabel()}`, keyMode: 'MANUAL' });
    expect(buildingResponse.statusCode).toBe(201);
    const building = buildingResponse.json<{ building: Entity }>().building;
    const expected = [];
    for (const [name, sortOrder, width] of [['C', 2, 200], ['B', 1, null], ['A', 1, 100]] as const) {
      const created = await write('/floors', { buildingId: building.id, name, sortOrder });
      expect(created.statusCode).toBe(201);
      let floor = FloorResponseSchema.parse(created.json()).floor;
      if (width !== null) {
        const uploaded = await write(`/floors/${floor.id}/plan`, { expectedVersion: floor.version, filename: '合成平面图.png', contentBase64: syntheticPlanPng(width, 80).toString('base64') }, admin, 'PUT');
        expect(uploaded.statusCode).toBe(200);
        floor = FloorResponseSchema.parse(uploaded.json()).floor;
        expect(floor.planAsset).toEqual({ id: expect.any(String), width, height: 80 });
      }
      expected.unshift(floor);
    }
    const excluded = await write('/floors', { buildingId: building.id, name: '合成已归档层', sortOrder: -1 });
    expect(excluded.statusCode).toBe(201);
    const archived = FloorResponseSchema.parse(excluded.json()).floor;
    expect((await write(`/floors/${archived.id}/archive`, { expectedVersion: archived.version })).statusCode).toBe(200);
    let queryCount = 0;
    const observer: KyselyPlugin = {
      transformQuery({ node }) { queryCount++; return node; },
      async transformResult({ result }) { return result; },
    };
    const controller = new InventoryController({ ...app.runtime, db: app.runtime.db.withPlugin(observer) }, reservationInventoryFacts);
    const first = FloorsResponseSchema.parse(await controller.floors(building.id));
    expect(queryCount).toBe(1);
    expect(first.floors).toEqual(expected);
    expect(first.floors[1]?.planAsset).toBeNull();
    const asset = expected[0]?.planAsset;
    if (!asset) throw new Error('Synthetic floor plan missing');
    const guest = await fixture();
    queryCount = 0;
    const before = RoomOptionsResponseSchema.parse(await controller.options('2099-10-02'));
    const optionQueries = queryCount;
    expect(optionQueries).toBeLessThanOrEqual(8);
    expect(before.rooms.find(r => r.roomId === guest.room.id)).toMatchObject({ roomNumber: '101', genderPolicy: 'ANY' });
    const addedIds = Array.from({ length: 25 }, () => randomUUID());
    await app.runtime.db.insertInto('floor').values(addedIds.map((id, index) => ({ id, building_id: building.id, name: `合成扩展层${index}`, sort_order: index + 3, plan_asset_id: asset.id }))).execute();
    queryCount = 0;
    const second = FloorsResponseSchema.parse(await controller.floors(building.id));
    expect(queryCount).toBe(1);
    expect(second.floors).toHaveLength(first.floors.length + addedIds.length);
    expect(second.floors.slice(0, 3)).toEqual(expected);
    for (const floor of second.floors.slice(3)) expect(floor.planAsset).toEqual(asset);
    const added = await write('/rooms', { ...guest.roomInput, buildingId: building.id, floorId: addedIds[0], genderPolicyOverride: 'MALE' });
    const other = RoomResponseSchema.parse(added.json()).room;
    queryCount = 0;
    const after = RoomOptionsResponseSchema.parse(await controller.options('2099-10-02'));
    expect(queryCount).toBe(optionQueries);
    expect(after.rooms).toHaveLength(before.rooms.length + 1);
    expect(after.rooms.find(r => r.roomId === other.id)).toMatchObject({ roomNumber: '101', genderPolicy: 'MALE' });
    const cleaner = await login(ids.cleaner);
    const response = await read(`/buildings/${building.id}/floors`, cleaner);
    expect(response.statusCode).toBe(200);
    expect(FloorsResponseSchema.parse(response.json())).toEqual(second);
    expect((await read(`/buildings/${building.id}/floors`, await login(ids.pending))).statusCode).toBe(403);
  });

  it('INV-01 IAM-02: catalog writes require administrator; housekeeping gets summary without detail/lock code; pending denied', async () => {
    const f = await fixture();
    const cleaner = await login(ids.cleaner); const front = await login(ids.front); const pending = await login(ids.pending);
    expect((await read('/buildings', pending)).statusCode).toBe(403);
    expect((await write('/buildings', { name: '合成越权', keyMode: 'MANUAL' }, front)).statusCode).toBe(403);
    expect((await read(`/floors/${f.floor.id}/rooms?date=2026-10-02`, cleaner)).statusCode).toBe(200);
    const summary = await read(`/floors/${f.floor.id}/rooms?date=2026-10-02`, cleaner);
    expect(summary.body).not.toMatch(/lockCode|reservationId|personId|identityNumber/);
    const options = '/room-options?date=2026-10-02';
    expect((await read(options, pending)).statusCode).toBe(403);
    const safe = RoomOptionsResponseSchema.parse((await read(options, cleaner)).json());
    expect(safe.rooms.some(r => r.roomId === f.room.id)).toBe(true);
    expect((await read(`/rooms/${f.room.id}`, cleaner)).statusCode).toBe(403);
    expect((await read(`/rooms/${f.room.id}`, front)).statusCode).toBe(200);
  });
  it('INV-01 INV-G OPS-02: concurrent identical room creation is one write/audit/outbox; same-building duplicate and stale edit rejected', async () => {
    const f = await fixture(); const key = randomUUID(); const body = { ...f.roomInput, number: '102' };
    const responses = await Promise.all(Array.from({ length: 5 }, () => write('/rooms', body, admin, 'POST', key)));
    expect(responses.map((r) => r.statusCode)).toEqual([201, 201, 201, 201, 201]);
    for (const response of responses) expect(response.json()).toEqual(responses[0]?.json());
    const room = responses[0]!.json<{ room: Entity }>().room;
    expect((await write('/rooms', body)).statusCode).toBe(409);
    const changed = await write(`/rooms/${room.id}`, { ...body, number: '103', expectedVersion: room.version }, admin, 'PUT');
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await write(`/rooms/${room.id}`, { ...body, number: '104', expectedVersion: room.version }, admin, 'PUT')).json<{ code: string }>().code).toBe('STALE_VERSION');
    const audit = await app.runtime.db.selectFrom('audit_event').selectAll().where('entity_id', '=', room.id).where('action', '=', 'inventory.room.created').execute();
    expect(audit).toHaveLength(1);
    const events = await app.runtime.db.selectFrom('outbox').selectAll().where(sql<boolean>`payload->>'operationKey'=${key}`).execute();
    expect(events).toHaveLength(1);
    expect((await read(`/audit/room/${room.id}`)).statusCode).toBe(200);
  });
  it('OPS-06 OPS-01: building card-mode changes retain actor and before/after once; stale or unauthorized changes leave the switch untouched', async () => {
    const f = await fixture();
    const before = await app.runtime.db.selectFrom('building').selectAll().where('id', '=', f.building.id).executeTakeFirstOrThrow();
    const input = { name: before.name, keyMode: 'NONE', expectedVersion: before.version };
    const key = randomUUID();
    const first = await write(`/buildings/${before.id}`, input, admin, 'PUT', key);
    expect(first.statusCode, first.body).toBe(200);
    const replay = await write(`/buildings/${before.id}`, input, admin, 'PUT', key);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(first.json());
    const front = await login(ids.front);
    expect((await write(`/buildings/${before.id}`, { ...input, keyMode: 'MANUAL', expectedVersion: before.version + 1 }, front, 'PUT')).statusCode).toBe(403);
    expect((await write(`/buildings/${before.id}`, { ...input, keyMode: 'MANUAL' }, admin, 'PUT')).json<{ code: string }>().code).toBe('STALE_VERSION');
    const stored = await app.runtime.db.selectFrom('building').select(['key_mode', 'version']).where('id', '=', before.id).executeTakeFirstOrThrow();
    expect(stored).toEqual({ key_mode: 'NONE', version: before.version + 1 });
    const events = await app.runtime.db.selectFrom('audit_event').selectAll().where('entity_type', '=', 'building').where('entity_id', '=', before.id).where('action', '=', 'inventory.building.updated').execute();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actor_id: ids.admin, before_after: { before: { keyMode: 'MANUAL', version: before.version }, after: { keyMode: 'NONE', version: before.version + 1 } } });
  });
  it('INV-02: default beds have stable IDs; explicit rename/add/remove preserves retained IDs; room type edits do not resize existing rooms', async () => {
    const f = await fixture(); expect(f.room.beds).toHaveLength(2);
    const changed = await write(`/rooms/${f.room.id}/beds`, { expectedVersion: f.room.version, beds: [{ id: f.room.beds[0]!.id, label: '东侧床' }, { label: '加床' }] }, admin, 'PUT');
    expect(changed.statusCode, changed.body).toBe(200);
    const detail = changed.json<{ room: { beds: { id: string; label: string }[] } }>().room;
    expect(detail.beds.find((b) => b.label === '东侧床')?.id).toBe(f.room.beds[0]!.id);
    expect(detail.beds.some((b) => b.id === f.room.beds[1]!.id)).toBe(false);
    const old = await app.runtime.db.selectFrom('bed').selectAll().where('id', '=', f.room.beds[1]!.id).executeTakeFirstOrThrow();
    expect(old.active).toBe(false);
    expect((await write(`/room-types/${f.roomType.id}`, { name: `合成新模板${syntheticLabel()}`, defaultBedCount: 4, genderPolicy: 'ANY', referencePriceCents: null, expectedVersion: f.roomType.version }, admin, 'PUT')).statusCode).toBe(200);
    expect((await read(`/rooms/${f.room.id}`)).json<{ room: { beds: object[] } }>().room.beds).toHaveLength(2);
  });
  it('INV-03 INV-04 INV-D: closure uses [arrival,departure), state follows facts and cancellation retains history', async () => {
    const f = await fixture(); const front = await login(ids.front);
    const response = await write(`/rooms/${f.room.id}/closures`, { expectedVersion: f.room.version, during: { from: '2026-10-02', to: '2026-10-04' }, type: 'MAINTENANCE', reason: '合成维修' }, front);
    expect(response.statusCode, response.body).toBe(201);
    const closed = (await read(`/rooms/${f.room.id}`)).json<{ room: Entity & { closures: { id: string; version: number }[] } }>().room;
    for (const [date, state] of [['2026-10-02', 'CLOSED'], ['2026-10-03', 'CLOSED'], ['2026-10-04', 'AVAILABLE']]) {
      const floor = (await read(`/floors/${f.floor.id}/rooms?date=${date}`)).json<{ rooms: { id: string; state: { baseState: string } }[] }>();
      expect(floor.rooms.find((r) => r.id === f.room.id)?.state.baseState).toBe(state);
    }
    const cancel = await write(`/closures/${closed.closures[0]!.id}/cancel`, { expectedVersion: closed.closures[0]!.version, reason: '合成维修已完成' }, front);
    expect(cancel.statusCode, cancel.body).toBe(200);
    const history = await app.runtime.db.selectFrom('room_closure').selectAll().where('id', '=', closed.closures[0]!.id).executeTakeFirstOrThrow();
    expect(history.active).toBe(false); expect(history.reason).toBe('合成维修'); expect(history.cancel_reason).toBe('合成维修已完成');
  });
  it('INV-01 INV-04: utility is NON_GUEST and excluded from guest totals; archives preserve records and cannot hide referenced metadata', async () => {
    const f = await fixture();
    const response = await write('/rooms', { ...f.roomInput, number: '布草间', kind: 'UTILITY', roomTypeId: null });
    expect(response.statusCode, response.body).toBe(201);
    const utility = response.json<{ room: Entity }>().room;
    const rooms = (await read(`/floors/${f.floor.id}/rooms?date=2026-10-02`)).json<{ totals: { rooms: number; beds: number; utilityRooms: number }; rooms: { id: string; state: { baseState: string } }[] }>();
    expect(rooms.totals).toMatchObject({ rooms: 1, beds: 2, utilityRooms: 1 });
    expect(rooms.rooms.find((r) => r.id === utility.id)?.state.baseState).toBe('NON_GUEST');
    const options = RoomOptionsResponseSchema.parse((await read('/room-options?date=2026-10-02')).json());
    expect(options.rooms.some(r => r.roomId === utility.id)).toBe(false);
    expect((await write(`/buildings/${f.building.id}/archive`, { expectedVersion: f.building.version })).statusCode).toBe(409);
    expect((await write(`/rooms/${utility.id}/archive`, { expectedVersion: utility.version })).statusCode).toBe(200);
    expect((await app.runtime.db.selectFrom('room').select('archived_at').where('id', '=', utility.id).executeTakeFirstOrThrow()).archived_at).not.toBeNull();
  });
  it('INV-02 INV-03 INV-B: injected future-stay facts stop occupied bed removal, closure and incompatible room-type gender', async () => {
    const f = await fixture();
    activityFacts.set(f.room.id, { uses: [{ reservationId: randomUUID(), reservationReference: '合成订单冲突', startDate: '2026-10-02', endDate: '2099-10-05', status: 'RESERVED', gender: 'MALE', bedIds: [f.room.beds[0]!.id], people: 1, occupiedBeds: 1, heldBeds: 1, unknownReason: null }], cleaning: [], verificationReasons: [] });
    const beds = await write(`/rooms/${f.room.id}/beds`, { expectedVersion: f.room.version, beds: [{ id: f.room.beds[1]!.id, label: '保留床' }] }, admin, 'PUT');
    expect(beds.statusCode, beds.body).toBe(409); expect(beds.json<{ code: string }>().code).toBe('BED_IN_USE');
    const closure = await write(`/rooms/${f.room.id}/closures`, { expectedVersion: f.room.version, during: { from: '2026-10-03', to: '2026-10-04' }, type: 'OTHER', reason: '合成重叠停用' });
    expect(closure.statusCode, closure.body).toBe(409); expect(closure.body).toContain('合成订单冲突');
    const type = await write(`/room-types/${f.roomType.id}`, { expectedVersion: f.roomType.version, name: `合成女众调整${syntheticLabel()}`, defaultBedCount: 2, genderPolicy: 'FEMALE', referencePriceCents: null }, admin, 'PUT');
    expect(type.statusCode, type.body).toBe(409); expect(type.json<{ code: string }>().code).toBe('ROOM_GENDER_CONFLICT');
    const persisted = (await read(`/rooms/${f.room.id}`)).json<{ room: { version: number; beds: object[] } }>().room;
    expect(persisted.version).toBe(f.room.version); expect(persisted.beds).toHaveLength(2);
    activityFacts.delete(f.room.id);
  });
  it('INV-01: independent administrators racing the same building/room number get one committed room and one explicit duplicate', async () => {
    const f = await fixture();
    expect((await write(`/staff/${ids.front}/access`, { roles: ['ADMIN'], enabled: true }, admin, 'PUT')).statusCode).toBe(200);
    try {
      const other = await login(ids.front);
      const responses = await Promise.all([write('/rooms', { ...f.roomInput, number: '并发房' }), write('/rooms', { ...f.roomInput, number: '并发房' }, other)]);
      expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 409]);
      expect(await app.runtime.db.selectFrom('room').select('id').where('building_id', '=', f.building.id).where('number', '=', '并发房').execute()).toHaveLength(1);
    } finally { await write(`/staff/${ids.front}/access`, { roles: ['FRONT_DESK'], enabled: true }, admin, 'PUT'); }
  });

  it('INV-01 INV-G: real XLSX preview then concurrent commit is all-or-nothing, repeatable and individually audited', async () => {
    const f = await fixture(); const upload = await workbook(f, ['导入001', '导入002']);
    const previewResponse = await write('/inventory/imports/preview', upload);
    expect(previewResponse.statusCode, previewResponse.body).toBe(200);
    const preview = previewResponse.json<{ batchId: string; contentHash: string; canCommit: boolean; errors: unknown[] }>();
    expect(preview.canCommit).toBe(true); expect(preview.errors).toHaveLength(0);
    const key = randomUUID();
    const responses = await Promise.all([write(`/inventory/imports/${preview.batchId}/commit`, { contentHash: preview.contentHash }, admin, 'POST', key), write(`/inventory/imports/${preview.batchId}/commit`, { contentHash: preview.contentHash }, admin, 'POST', key)]);
    expect(responses.map((r) => r.statusCode)).toEqual([200, 200]); expect(responses[0]?.json()).toEqual(responses[1]?.json());
    const result = responses[0]!.json<{ createdCount: number; roomIds: string[] }>(); expect(result.createdCount).toBe(2);
    const repeat = await write(`/inventory/imports/${preview.batchId}/commit`, { contentHash: preview.contentHash }); expect(repeat.json()).toEqual(result);
    expect(await app.runtime.db.selectFrom('audit_event').select('id').where('entity_id', 'in', result.roomIds).where('action', '=', 'inventory.room.imported').execute()).toHaveLength(2);
    expect(await app.runtime.db.selectFrom('audit_event').select('id').where('entity_id', '=', preview.batchId).where('action', '=', 'inventory.import.committed').execute()).toHaveLength(1);
  });
  it('INV-01: metadata changed after preview rejects commit; a late duplicate rolls back earlier imported rows and their audit', async () => {
    const stale = await fixture(); const preview = (await write('/inventory/imports/preview', await workbook(stale, ['变更001']))).json<{ batchId: string; contentHash: string }>();
    expect((await write(`/buildings/${stale.building.id}`, { name: `合成改名${syntheticLabel()}`, keyMode: 'MANUAL', expectedVersion: stale.building.version }, admin, 'PUT')).statusCode).toBe(200);
    const rejected = await write(`/inventory/imports/${preview.batchId}/commit`, { contentHash: preview.contentHash }); expect(rejected.statusCode, rejected.body).toBe(409); expect(rejected.json<{ code: string }>().code).toBe('IMPORT_STALE');
    const race = await fixture(); const racePreview = (await write('/inventory/imports/preview', await workbook(race, ['先插入', '后冲突']))).json<{ batchId: string; contentHash: string }>();
    expect((await write('/rooms', { ...race.roomInput, number: '后冲突' })).statusCode).toBe(201);
    const failed = await write(`/inventory/imports/${racePreview.batchId}/commit`, { contentHash: racePreview.contentHash }); expect(failed.statusCode, failed.body).toBe(409);
    expect(await app.runtime.db.selectFrom('room').select('id').where('building_id', '=', race.building.id).where('number', '=', '先插入').execute()).toHaveLength(0);
    expect(await app.runtime.db.selectFrom('inventory_import_batch').select('state').where('id', '=', racePreview.batchId).executeTakeFirstOrThrow()).toEqual({ state: 'PREVIEW' });
  });
  it('INV-01: failed row preflight writes no rooms, batches belong to their actor, template downloads as a real XLSX', async () => {
    const f = await fixture(); const bad = await write('/inventory/imports/preview', await workbook(f, ['101']));
    expect(bad.statusCode).toBe(200); const result = bad.json<{ batchId: string; contentHash: string; canCommit: boolean; errors: { rowNumber: number }[] }>();
    expect(result.canCommit).toBe(false); expect(result.errors[0]?.rowNumber).toBe(2);
    expect((await write(`/inventory/imports/${result.batchId}/commit`, { contentHash: result.contentHash })).statusCode).toBe(400);
    expect((await write(`/staff/${ids.front}/access`, { roles: ['ADMIN'], enabled: true }, admin, 'PUT')).statusCode).toBe(200);
    try { const other = await login(ids.front); expect((await write(`/inventory/imports/${result.batchId}/commit`, { contentHash: result.contentHash }, other)).statusCode).toBe(404); }
    finally { await write(`/staff/${ids.front}/access`, { roles: ['FRONT_DESK'], enabled: true }, admin, 'PUT'); }
    const template = await read('/inventory/imports/template'); expect(template.statusCode).toBe(200); expect(template.headers['content-type']).toContain('spreadsheetml');
    const parsed = await parseInventoryWorkbook(template.rawPayload); expect(parsed.errors.map((e) => e.code)).toEqual(['EMPTY_WORKBOOK']);
  });

  it('INV-01 INV-05: validated PNG over ordinary JSON limit uploads transactionally; corrupt upload and oversized ordinary request do not change the floor', async () => {
    const f = await fixture(); const png = syntheticPlanPng(200, 200); expect(png.length).toBeGreaterThan(64 * 1024);
    const uploaded = await write(`/floors/${f.floor.id}/plan`, { expectedVersion: f.floor.version, filename: '合成平面图.png', contentBase64: png.toString('base64') }, admin, 'PUT');
    expect(uploaded.statusCode, uploaded.body).toBe(200); const floor = uploaded.json<{ floor: Entity & { planAsset: { id: string; width: number; height: number } } }>().floor;
    expect(floor.planAsset).toMatchObject({ width: 200, height: 200 });
    const image = await read(`/plan-assets/${floor.planAsset.id}`); expect(image.statusCode).toBe(200); expect(image.rawPayload).toEqual(png); expect(image.headers['x-content-type-options']).toBe('nosniff');
    const corrupt = Buffer.from(png); corrupt[40] = (corrupt[40] ?? 0) ^ 0xff;
    expect((await write(`/floors/${f.floor.id}/plan`, { expectedVersion: floor.version, filename: '合成损坏.png', contentBase64: corrupt.toString('base64') }, admin, 'PUT')).statusCode).toBe(400);
    expect((await app.runtime.db.selectFrom('floor').select('version').where('id', '=', floor.id).executeTakeFirstOrThrow()).version).toBe(floor.version);
    const large = await write('/buildings', { name: '合成'.repeat(40000), keyMode: 'MANUAL' }); expect(large.statusCode).toBe(413); expect(large.json<{ code: string }>().code).toBe('VALIDATION_ERROR');
  });
  it('INV-01 uploaded metadata never reaches stored/downloaded PNG or audit; digest binds the exact sanitized image', async () => {
    const f = await fixture(), marker = 'SYNTHETIC_PRIVATE_PNG_AUTHOR';
    const clean = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYOACAAAOAAveix9kAAAAAElFTkSuQmCC', 'base64');
    const exactDigest = 'be7d001b34a91753880959f28c8b2b716876f32984c46a72bdb6bd3ff50c20fc';
    expect(createHash('sha256').update(clean).digest('hex')).toBe(exactDigest);
    const payload = Buffer.concat([Buffer.from('tEXt'), Buffer.from(`Author\0${marker}`)]), size = Buffer.alloc(4), checksum = Buffer.alloc(4);
    size.writeUInt32BE(payload.length - 4); checksum.writeUInt32BE(crc32(payload));
    const dirty = Buffer.concat([clean.subarray(0, 33), size, payload, checksum, clean.subarray(33)]);
    const uploaded = await write(`/floors/${f.floor.id}/plan`, { expectedVersion: f.floor.version, filename: '合成隐私平面图.png', contentBase64: dirty.toString('base64') }, admin, 'PUT');
    expect(uploaded.statusCode, uploaded.body).toBe(200);
    const floor = FloorResponseSchema.parse(uploaded.json()).floor, assetId = floor.planAsset!.id;
    const image = await read(`/plan-assets/${assetId}`), stored = await app.runtime.db.selectFrom('plan_asset').selectAll().where('id', '=', assetId).executeTakeFirstOrThrow();
    expect(image.statusCode).toBe(200); expect(image.rawPayload).toEqual(clean); expect(stored.data).toEqual(clean);
    expect(stored.digest).toBe(exactDigest);
    expect(stored.digest).toBe(createHash('sha256').update(image.rawPayload).digest('hex'));
    expect(stored.digest).not.toBe(createHash('sha256').update(dirty).digest('hex'));
    expect(image.headers['x-content-type-options']).toBe('nosniff');
    const audits = await app.runtime.db.selectFrom('audit_event').selectAll().where('entity_id', '=', floor.id).execute();
    expect(JSON.stringify(audits).includes(marker)).toBe(false);
    expect(JSON.stringify(audits)).toContain(stored.digest);
    const corrupted = Buffer.from(dirty); corrupted[33 + size.length + payload.length] = corrupted[33 + size.length + payload.length]! ^ 1;
    expect((await write(`/floors/${floor.id}/plan`, { expectedVersion: floor.version, filename: '合成损坏元数据.png', contentBase64: corrupted.toString('base64') }, admin, 'PUT')).statusCode).toBe(400);
    expect((await app.runtime.db.selectFrom('floor').select(['version', 'plan_asset_id']).where('id', '=', floor.id).executeTakeFirstOrThrow())).toEqual({ version: floor.version, plan_asset_id: assetId });
  });
  it('INV-01 unsupported ICC upload explains standard sRGB export and never creates an asset or changes the floor', async () => {
    const f = await fixture(), source = syntheticPlanPng(2, 2);
    const payload = Buffer.concat([Buffer.from('iCCP'), Buffer.from('Synthetic\0\0'), deflateSync(Buffer.from('SYNTHETIC_PROFILE'))]), size = Buffer.alloc(4), checksum = Buffer.alloc(4);
    size.writeUInt32BE(payload.length - 4); checksum.writeUInt32BE(crc32(payload));
    const image = Buffer.concat([source.subarray(0, 33), size, payload, checksum, source.subarray(33)]);
    const before = await app.runtime.db.selectFrom('plan_asset').select('id').execute();
    const response = await write(`/floors/${f.floor.id}/plan`, { expectedVersion: f.floor.version, filename: '合成ICC.png', contentBase64: image.toString('base64') }, admin, 'PUT');
    expect(response.statusCode).toBe(400); expect(response.json()).toMatchObject({ code: 'ASSET_COLOR_PROFILE_UNSUPPORTED' });
    expect(response.json<{message:string}>().message).toContain('另存为标准 sRGB PNG');
    expect(await app.runtime.db.selectFrom('plan_asset').select('id').execute()).toEqual(before);
    expect(await app.runtime.db.selectFrom('floor').select(['version', 'plan_asset_id']).where('id', '=', f.floor.id).executeTakeFirstOrThrow()).toEqual({ version: f.floor.version, plan_asset_id: null });
  });
  it('INV-04 INV-05: actual floor/detail JSON conforms to shared strict schemas and chosen business date; year zero is rejected', async () => {
    const f = await fixture();
    const input = { expectedVersion: f.room.version, during: { from: '2099-10-02', to: '2099-10-04' }, type: 'OTHER', reason: '合成未来保留' };
    expect((await write(`/rooms/${f.room.id}/closures`, input)).statusCode).toBe(201);
    const floor = FloorRoomsResponseSchema.parse((await read(`/floors/${f.floor.id}/rooms?date=2099-10-02`)).json());
    const detail = RoomResponseSchema.parse((await read(`/rooms/${f.room.id}?date=2099-10-02`)).json());
    expect(detail.room.state).toEqual(floor.rooms.find((r) => r.id === f.room.id)?.state); expect(detail.room.state.baseState).toBe('CLOSED');
    const options = RoomOptionsResponseSchema.parse((await read('/room-options?date=2099-10-02')).json());
    expect(options.rooms.find(r => r.roomId === f.room.id)?.state).toEqual({ baseState: 'CLOSED', needsVerification: detail.room.state.needsVerification });
    expect((await read('/room-options?date=0000-01-01')).statusCode).toBe(400);
    expect((await read(`/floors/${f.floor.id}/rooms?date=0000-01-01`)).statusCode).toBe(400);
  });

  it('INV-01 OPS-01 INV-K: personal identity/contact strings in inventory free text are rejected before business, audit and receipt persistence', async () => {
    const f = await fixture(); const phone = '18800001111'; const identity = '11010119900101002X'; const reason = `合成错误输入 ${phone} ${identity}`;
    const bad = await write(`/rooms/${f.room.id}/closures`, { expectedVersion: f.room.version, during: { from: '2099-10-02', to: '2099-10-04' }, type: 'OTHER', reason });
    expect(bad.statusCode, bad.body).toBe(400);
    const badTag = await write('/rooms', { ...f.roomInput, number: '隐私校验', tags: [reason] }); expect(badTag.statusCode, badTag.body).toBe(400);
    expect(await app.runtime.db.selectFrom('room_closure').select('id').where('room_id', '=', f.room.id).execute()).toHaveLength(0);
    for (const token of [phone, identity]) {
      const found = await sql<{ count: string }>`select count(*) as count from audit_event where before_after::text like ${`%${token}%`}`.execute(app.runtime.db);
      expect(Number(found.rows[0]?.count)).toBe(0);
    }
  });

  it('INV-01: archive releases the room number for XLSX and manual creation with a new identity; old room and beds remain unchanged', async () => {
    const f = await fixture(); const oldBeds = await app.runtime.db.selectFrom('bed').selectAll().where('room_id', '=', f.room.id).orderBy('id').execute();
    expect((await write(`/rooms/${f.room.id}/archive`, { expectedVersion: f.room.version })).statusCode).toBe(200);
    const preview = await write('/inventory/imports/preview', await workbook(f, ['101']));
    expect(preview.statusCode, preview.body).toBe(200);
    const batch = preview.json<{ batchId: string; contentHash: string; canCommit: boolean; errors: unknown[] }>();
    expect(batch.canCommit, JSON.stringify(batch.errors)).toBe(true);
    const committed = await write(`/inventory/imports/${batch.batchId}/commit`, { contentHash: batch.contentHash });
    expect(committed.statusCode, committed.body).toBe(200);
    const freshId = committed.json<{ roomIds: string[] }>().roomIds[0]!; expect(freshId).not.toBe(f.room.id);
    const fresh = RoomResponseSchema.parse((await read(`/rooms/${freshId}`)).json()).room;
    expect(fresh.beds.every((b) => !oldBeds.some((old) => old.id === b.id))).toBe(true);
    expect(await app.runtime.db.selectFrom('bed').selectAll().where('room_id', '=', f.room.id).orderBy('id').execute()).toEqual(oldBeds);
    expect((await app.runtime.db.selectFrom('room').select('archived_at').where('id', '=', f.room.id).executeTakeFirstOrThrow()).archived_at).not.toBeNull();
    expect((await write(`/rooms/${freshId}/archive`, { expectedVersion: fresh.version })).statusCode).toBe(200);
    const manual = await write('/rooms', f.roomInput); expect(manual.statusCode, manual.body).toBe(201);
    const manualId = manual.json<{ room: Entity }>().room.id; expect([f.room.id, freshId]).not.toContain(manualId);
    const duplicate = await write('/rooms', f.roomInput); expect(duplicate.statusCode).toBe(409); expect(duplicate.body).toContain('未归档');
    const duplicatePreview = await write('/inventory/imports/preview', await workbook(f, ['101']));
    expect(duplicatePreview.json<{ canCommit: boolean }>().canCommit).toBe(false); expect(duplicatePreview.body).toContain('未归档');
  });

  it('INV-01 INV-G: concurrent manual create and XLSX commit reuse an archived number at most once', async () => {
    const f = await fixture();
    expect((await write(`/rooms/${f.room.id}/archive`, { expectedVersion: f.room.version })).statusCode).toBe(200);
    expect((await write(`/staff/${ids.front}/access`, { roles: ['ADMIN'], enabled: true }, admin, 'PUT')).statusCode).toBe(200);
    try {
    const other = await login(ids.front);
    const batchResponse = await write('/inventory/imports/preview', await workbook(f, ['101']), other);
    const batch = batchResponse.json<{ batchId: string; contentHash: string; canCommit: boolean }>(); expect(batch.canCommit).toBe(true);
    const responses = await Promise.all([write('/rooms', f.roomInput), write(`/inventory/imports/${batch.batchId}/commit`, { contentHash: batch.contentHash }, other)]);
    expect(responses.filter((r) => r.statusCode === 200 || r.statusCode === 201)).toHaveLength(1);
    expect(responses.filter((r) => r.statusCode === 409)).toHaveLength(1);
    const rooms = await app.runtime.db.selectFrom('room').select(['id', 'archived_at']).where('building_id', '=', f.building.id).where('number', '=', '101').execute();
    expect(rooms.filter((r) => r.archived_at === null)).toHaveLength(1); expect(rooms.filter((r) => r.id === f.room.id && r.archived_at !== null)).toHaveLength(1);
    } finally { await write(`/staff/${ids.front}/access`, { roles: ['FRONT_DESK'], enabled: true }, admin, 'PUT'); }
  });

  it('INV-01: same-name replacement catalogs direct XLSX to the new building, floor and type without changing historical references', async () => {
    const f = await fixture();
    const building = await app.runtime.db.selectFrom('building').select('name').where('id', '=', f.building.id).executeTakeFirstOrThrow();
    const type = await app.runtime.db.selectFrom('room_type').select('name').where('id', '=', f.roomType.id).executeTakeFirstOrThrow();
    for (const [path, entity] of [['rooms', f.room], ['floors', f.floor], ['room-types', f.roomType], ['buildings', f.building]] as const) {
      const result = await write(`/${path}/${entity.id}/archive`, { expectedVersion: entity.version }); expect(result.statusCode, result.body).toBe(200);
    }
    const nextBuilding = await write('/buildings', { name: building.name, keyMode: 'MANUAL' }); expect(nextBuilding.statusCode, nextBuilding.body).toBe(201);
    const buildingId = nextBuilding.json<{ building: Entity }>().building.id;
    const nextFloor = await write('/floors', { buildingId, name: '一层', sortOrder: 1 }); expect(nextFloor.statusCode, nextFloor.body).toBe(201);
    const floorId = nextFloor.json<{ floor: Entity }>().floor.id;
    const nextType = await write('/room-types', { name: type.name, defaultBedCount: 2, genderPolicy: 'ANY', referencePriceCents: null }); expect(nextType.statusCode, nextType.body).toBe(201);
    const typeId = nextType.json<{ roomType: Entity }>().roomType.id;
    const preview = await write('/inventory/imports/preview', await workbook(f, ['101']));
    const batch = preview.json<{ batchId: string; contentHash: string; canCommit: boolean }>(); expect(batch.canCommit, preview.body).toBe(true);
    const committed = await write(`/inventory/imports/${batch.batchId}/commit`, { contentHash: batch.contentHash }); expect(committed.statusCode, committed.body).toBe(200);
    const newRoomId = committed.json<{ roomIds: string[] }>().roomIds[0]!;
    const newRoom = await app.runtime.db.selectFrom('room').selectAll().where('id', '=', newRoomId).executeTakeFirstOrThrow();
    expect(newRoom).toMatchObject({ building_id: buildingId, floor_id: floorId, room_type_id: typeId, archived_at: null });
    const oldRoom = await app.runtime.db.selectFrom('room').selectAll().where('id', '=', f.room.id).executeTakeFirstOrThrow();
    expect(oldRoom).toMatchObject({ building_id: f.building.id, floor_id: f.floor.id, room_type_id: f.roomType.id }); expect(oldRoom.archived_at).not.toBeNull();
    expect(buildingId).not.toBe(f.building.id); expect(floorId).not.toBe(f.floor.id); expect(typeId).not.toBe(f.roomType.id);
  });

});
