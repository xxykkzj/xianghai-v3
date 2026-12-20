import { randomBytes, randomUUID } from 'node:crypto';
import { request, type APIRequestContext } from '@playwright/test';
import { seedSyntheticInventory, seedSyntheticStaff } from '@hms/uat-data';
import type { prepareTestDatabase } from '@hms/db/testing';
import { DraftResponseSchema, ReservationResponseSchema, SessionResponseSchema, StayOperationResponseSchema, AllocationPreviewResponseSchema, type Reservation } from '@hms/contracts';
import { CSRF_COOKIE, SESSION_COOKIE } from '../../apps/api/src/authentication.js';
import { digest } from '../../apps/api/src/security.js';
import { requireFact } from './metrics.js';
export const ORIGIN = 'http://127.0.0.1:5173';
export const API_ORIGIN = 'http://127.0.0.1:4310';
export type TestDatabase = Awaited<ReturnType<typeof prepareTestDatabase>>;
export type Actor = { id: string; csrf: string; client: APIRequestContext };
export type Room = { id: string; version: number; number: string };
export type Period = { from: string; to: string };
export const day = (offset = 0) => new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10);
/** Only this runner's already guarded empty TEST database may receive fixture rows. */
export async function catalog(db: TestDatabase) {
 const marker = await db.db.selectFrom('environment_marker').select('purpose').where('singleton', '=', true).executeTakeFirst();
 requireFact(marker?.purpose === 'TEST', 'PERFORMANCE_TEST_MARKER_REQUIRED');
 await seedSyntheticStaff(db.db); await seedSyntheticInventory(db.db);
 const buildingId = randomUUID(), roomTypeId = randomUUID(), spareTypeId = randomUUID();
 const floors = [{ id: randomUUID(), name: '性能甲层' }, { id: randomUUID(), name: '性能乙层' }], spareFloorId = randomUUID();
 const rooms = floors.map((floor, f) => Array.from({ length: 50 }, (_, n) => ({ id: randomUUID(), version: 1, number: `性能${f === 0 ? '甲' : '乙'}${String(n + 1).padStart(2, '0')}`, floorId: floor.id, slot: n })));
 const spareRooms = Array.from({ length: 12 }, (_, n) => ({ id: randomUUID(), version: 1, number: `性能空房${n + 1}` }));
 await db.db.transaction().execute(async tx => {
  const plan = await tx.selectFrom('plan_asset').select('id').orderBy('id').executeTakeFirstOrThrow();
  await tx.insertInto('building').values({ id: buildingId, name: '合成性能测量楼', key_mode: 'NONE' }).execute();
  await tx.insertInto('room_type').values([{ id: roomTypeId, name: '合成性能五床房', default_bed_count: 5, gender_policy: 'ANY' }, { id: spareTypeId, name: '合成性能单床房', default_bed_count: 1, gender_policy: 'ANY' }]).execute();
  await tx.insertInto('floor').values([...floors.map((floor, i) => ({ id: floor.id, building_id: buildingId, name: floor.name, sort_order: i, plan_asset_id: plan.id })), { id: spareFloorId, building_id: buildingId, name: '性能待分房层', sort_order: 3, plan_asset_id: null }]).execute();
  for (const floorRooms of rooms) {
   await tx.insertInto('room').values(floorRooms.map(room => ({ id: room.id, building_id: buildingId, floor_id: room.floorId, room_type_id: roomTypeId, number: room.number, kind: 'GUEST' as const, map_x: .005 + (room.slot % 10) * .099, map_y: .005 + Math.floor(room.slot / 10) * .198, map_width: .09, map_height: .18 }))).execute();
   await tx.insertInto('bed').values(floorRooms.flatMap(room => Array.from({ length: 5 }, (_, i) => ({ id: randomUUID(), room_id: room.id, label: `合成床${i + 1}` })))).execute();
  }
  await tx.insertInto('room').values(spareRooms.map(room => ({ id: room.id, building_id: buildingId, floor_id: spareFloorId, room_type_id: spareTypeId, number: room.number, kind: 'GUEST' as const }))).execute();
  await tx.insertInto('bed').values(spareRooms.map(room => ({ id: randomUUID(), room_id: room.id, label: '合成单床' }))).execute();
 });
 return { buildingId, floors: floors.map((floor, i) => ({ ...floor, rooms: rooms[i]! })), peakRooms: rooms.flat(), spareRooms };
}
export async function actor(db: TestDatabase, ordinal: number, role:'FRONT_DESK'|'ADMIN'='FRONT_DESK'): Promise<Actor> {
 const id = randomUUID(), token = randomBytes(32).toString('hex'), csrf = randomBytes(32).toString('hex');
 await db.db.transaction().execute(async tx => {
  await tx.insertInto('staff').values({ id, name: `合成性能前台${ordinal}`, dingtalk_user_id: null }).execute();
  await tx.insertInto('staff_role').values({ staff_id: id, role }).execute();
  await tx.insertInto('session').values({ id: randomUUID(), staff_id: id, token_hash: digest(token), csrf_hash: digest(csrf), expires_at: new Date(Date.now() + 3600000) }).execute();
 });
 const client = await request.newContext({ baseURL: ORIGIN, storageState: { cookies: [
  { name: SESSION_COOKIE, value: token, domain: '127.0.0.1', path: '/', httpOnly: true, secure: false, sameSite: 'Strict', expires: -1 },
  { name: CSRF_COOKIE, value: csrf, domain: '127.0.0.1', path: '/', httpOnly: true, secure: false, sameSite: 'Strict', expires: -1 },
 ], origins: [] } });
 try {
  const response = await client.get('/api/session'); requireFact(response.ok(), 'PERFORMANCE_SESSION_REJECTED');
  const session = SessionResponseSchema.parse(await response.json());
  requireFact(session.staff.id === id && session.roles.length === 1 && session.roles[0] === role, 'PERFORMANCE_ACTOR_MISMATCH');
  return { id, csrf, client };
 } catch (error) { await client.dispose(); throw error; }
}
export async function write(who: Actor, path: string, body: object, method: 'POST' | 'PUT' = 'POST') {
 const started = performance.now();
 const response = await who.client.fetch('/api'+path, { method, data: body, timeout: 30000, maxRetries: 0, headers: { origin: ORIGIN, 'x-csrf-token': who.csrf, 'idempotency-key': randomUUID() } });
 const buffer = await response.body(), elapsedMs = performance.now() - started;
 const result: unknown = JSON.parse(buffer.toString('utf8'));
 return { status: response.status(), body: result, elapsedMs, started };
}
export async function createOrder(who: Actor, count: number, during: Period): Promise<Reservation> {
 const draftId = randomUUID();
 const result = await write(who, '/reservation-drafts/'+draftId, { expectedVersion: 0, payload: { source: 'FRONT_DESK', mode: 'PERSON', during, contact: null, referrer: null, remarks: '', members: Array.from({ length: count }, (_, n) => ({ id: randomUUID(), personId: null, name: `合成性能客${n + 1}`, gender: 'MALE', phone: null, document: { action: 'CLEAR' } })) } }, 'PUT');
 requireFact(result.status === 200, 'PERFORMANCE_DRAFT_REJECTED');
 const draft = DraftResponseSchema.parse(result.body).draft;
 const created = await write(who, '/reservations', { draftId, draftVersion: draft.version }); requireFact(created.status === 201, 'PERFORMANCE_ORDER_REJECTED');
 return ReservationResponseSchema.parse(created.body).reservation;
}
export function placement(order: Reservation, room: Room, memberIds = order.members.map(member => member.id)) {
 return { clientId: randomUUID(), mode: 'PERSON' as const, roomId: room.id, roomVersion: room.version, during: order.during, allocationMode: 'EXCLUSIVE' as const, memberIds };
}
export async function peakOccupancy(who: Actor, rooms: Room[]) {
 const order = await createOrder(who, 500, { from: day(), to: day(3) });
 const committed = await write(who, `/reservations/${order.id}/allocation/commit`, { expectedVersion: order.version, placements: rooms.map((room, i) => placement(order, room, order.members.slice(i * 5, i * 5 + 5).map(member => member.id))) });
 requireFact(committed.status === 200, 'PERFORMANCE_PEAK_ALLOCATION_REJECTED');
 const allocated = ReservationResponseSchema.parse(committed.body).reservation;
 requireFact(allocated.stays.length === 100, 'PERFORMANCE_PEAK_STAY_COUNT');
 const checkedIn = await write(who, `/reservations/${order.id}/stays/check-in`, { expectedVersion: allocated.version, occurrence: { kind: 'NOW' }, selections: allocated.stays.map(stay => ({ scope: 'ROOM', stayId: stay.id, expectedStayVersion: stay.version })) });
 requireFact(checkedIn.status === 200, 'PERFORMANCE_PEAK_CHECKIN_REJECTED');
 const actual = StayOperationResponseSchema.parse(checkedIn.body).reservation;
 requireFact(actual.stays.every(stay => stay.status === 'IN_HOUSE') && actual.stays.reduce((count, stay) => count + (stay.occupants ?? []).filter(person => person.actualCheckInAt && !person.actualCheckOutAt).length, 0) === 500, 'PERFORMANCE_PEAK_ACTUAL_COUNT');
 return actual.id;
}
export async function preview(who: Actor, order: Reservation, room: Room) {
 const body = { expectedVersion: order.version, placements: [placement(order, room)] };
 const result = await write(who, `/reservations/${order.id}/allocation/preview`, body);
 requireFact(result.status === 200 && AllocationPreviewResponseSchema.parse(result.body).allowed, 'PERFORMANCE_PREVIEW_REJECTED');
 return body;
}
