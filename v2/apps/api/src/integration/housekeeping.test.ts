import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { teamFixture } from './team-test-fixtures.js';
let f: Awaited<ReturnType<typeof teamFixture>>;
const day = (offset: number) => new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10);
async function fixture(type: 'CLEANING' | 'MAINTENANCE' | 'INSPECTION' = 'CLEANING') {
  return f.app.runtime.db.transaction().execute(async db => {
    const building = randomUUID(), floor = randomUUID(), roomType = randomUUID(), room = randomUUID(), task = randomUUID();
    await db.insertInto('building').values({ id: building, name: syntheticLabel(building), key_mode: 'NONE' }).execute();
    await db.insertInto('floor').values({ id: floor, building_id: building, name: syntheticLabel(floor) }).execute();
    await db.insertInto('room_type').values({ id: roomType, name: syntheticLabel(roomType), default_bed_count: 1, gender_policy: 'ANY' }).execute();
    await db.insertInto('room').values({ id: room, building_id: building, floor_id: floor, room_type_id: roomType, number: '合成保洁房', kind: 'GUEST' }).execute();
    await db.insertInto('bed').values({ id: randomUUID(), room_id: room, label: '合成床' }).execute();
    await db.insertInto('task').values({ id: task, room_id: room, type }).execute(); return { task, room, building, floor };
  });
}
beforeAll(async () => { f = await teamFixture(); });
afterAll(async () => { await f?.app.close(); });
describe('HK-03 HK-04 HK-05 HK-06 real HTTP task workflow', () => {
  it('HK-03 HK-06 cleaner reads only task summary and completes once with current actor, version and receipt', async () => {
    const x = await fixture(); const listed = await f.read(`/tasks?floorId=${x.floor}`, f.cleaner);
    expect(listed.statusCode, listed.body).toBe(200);
    const page = listed.json<{ tasks: { id: string; version: number }[] }>(); expect(page.tasks.map(t => t.id)).toEqual([x.task]);
    const key = randomUUID(), input = { expectedVersion: page.tasks[0]!.version, confirmed: true };
    const response = await f.write(`/tasks/${x.task}/complete`, input, f.cleaner, 'POST', key); expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ task: { status: 'DONE', completedBy: { id: '00000000-0000-4000-8000-000000000003' } }, roomState: { baseState: 'AVAILABLE' } });
    expect((await f.write(`/tasks/${x.task}/complete`, input, f.cleaner, 'POST', key)).json()).toEqual(response.json());
    const receipt = await f.read(`/tasks/${x.task}/operations/${key}`, f.cleaner); expect(receipt.statusCode, receipt.body).toBe(200); expect(receipt.json()).toMatchObject({ state: 'COMPLETED', status: 200, body: response.json() });
    expect((await f.write(`/tasks/${x.task}/complete`, { expectedVersion: response.json<{ task: { version: number } }>().task.version, confirmed: true }, f.cleaner)).json()).toMatchObject({ code: 'TASK_STATE_CONFLICT' });
    for (const name of ['reservationId', 'reservation', 'order', 'occupant', 'source', 'phone', 'document', 'lockCode']) expect(JSON.stringify(response.json())).not.toContain(`"${name}"`);
  });
  it('HK-03 two employees cannot silently complete another assignee task; frontline can explicitly reassign', async () => {
    const x = await fixture(); const claimed = await f.write(`/tasks/${x.task}/claim`, { expectedVersion: 1 }, f.cleaner); expect(claimed.statusCode, claimed.body).toBe(200);
    const version = claimed.json<{ task: { version: number } }>().task.version;
    expect((await f.write(`/tasks/${x.task}/complete`, { expectedVersion: version, confirmed: true }, f.front)).json()).toMatchObject({ code: 'TASK_ASSIGNED_TO_OTHER' });
    const assigned = await f.write(`/tasks/${x.task}/assign`, { expectedVersion: version, assigneeId: '00000000-0000-4000-8000-000000000002' }); expect(assigned.statusCode, assigned.body).toBe(200);
    const done = await f.write(`/tasks/${x.task}/complete`, { expectedVersion: assigned.json<{ task: { version: number } }>().task.version, confirmed: true }); expect(done.statusCode, done.body).toBe(200);
  });
  it('HK-05 HK-06 cleaner cannot create or complete maintenance and errors contain no lodging data', async () => {
    const x = await fixture('MAINTENANCE'); const response = await f.write(`/tasks/${x.task}/complete`, { expectedVersion: 1, confirmed: true }, f.cleaner);
    expect(response.statusCode, response.body).toBe(403); expect(response.json()).toMatchObject({ code: 'FORBIDDEN' });
    const created = await f.write('/tasks', { roomId: x.room, expectedRoomVersion: 1, type: 'MAINTENANCE', description: '合成维修', closure: null }, f.cleaner); expect(created.statusCode, created.body).toBe(403);
  });
  it('HK-05 overdue linked maintenance closes the current room until completion; its create receipt is safe', async () => {
    const x = await fixture('INSPECTION'), key = randomUUID();
    const response = await f.write('/tasks', { roomId: x.room, expectedRoomVersion: 1, type: 'MAINTENANCE', description: '合成超期维修', closure: { during: { from: day(-3), to: day(-1) }, reason: '合成超期维修停用' } }, f.front, 'POST', key);
    expect(response.statusCode, response.body).toBe(201); const result = response.json<{ task: { id: string; version: number } }>(); expect(response.json()).toMatchObject({ roomState: { baseState: 'CLOSED' } });
    const receipt = await f.read(`/tasks/operations/${key}`); expect(receipt.statusCode, receipt.body).toBe(200); expect(receipt.json()).toMatchObject({ state: 'COMPLETED', body: response.json() });
    const done = await f.write(`/tasks/${result.task.id}/complete`, { expectedVersion: result.task.version, confirmed: true }); expect(done.statusCode, done.body).toBe(200); expect(done.json()).toMatchObject({ roomState: { baseState: 'AVAILABLE' } });
  });
  it('HK-05 future maintenance can finish early while independent closure still prevents admission', async () => {
    const x = await fixture('INSPECTION'); const closure = randomUUID();
    await f.app.runtime.db.insertInto('room_closure').values({ id: closure, room_id: x.room, type: 'OTHER', reason: '合成独立停用', during: `[${day(0)},${day(1)})` }).execute();
    const response = await f.write('/tasks', { roomId: x.room, expectedRoomVersion: 1, type: 'MAINTENANCE', description: '合成未来提前修好', closure: { during: { from: day(2), to: day(3) }, reason: '合成未来维修' } });
    expect(response.statusCode, response.body).toBe(201); const task = response.json<{ task: { id: string; version: number } }>().task;
    const done = await f.write(`/tasks/${task.id}/complete`, { expectedVersion: task.version, confirmed: true }); expect(done.statusCode, done.body).toBe(200); expect(done.json()).toMatchObject({ roomState: { baseState: 'CLOSED' } });
    expect((await f.app.runtime.db.selectFrom('room_closure').select('active').where('id', '=', closure).executeTakeFirstOrThrow()).active).toBe(true);
  });
});

async function roomBlock(roomId: string, inHouse: boolean) {
  return f.app.runtime.db.transaction().execute(async db => {
    const reservation = randomUUID(), stay = randomUUID(), during = `[${day(0)},${day(3)})`;
    const bed = await db.selectFrom('bed').select('id').where('room_id', '=', roomId).where('active', '=', true).executeTakeFirstOrThrow();
    await db.insertInto('reservation').values({ id: reservation, reference: `合成任务住宿${reservation}`, source: 'FRONT_DESK', mode: 'ROOM_BLOCK', during }).execute();
    await db.insertInto('room_stay').values({ id: stay, reservation_id: reservation, room_id: roomId, during, exclusive: true, gender_key: 'MALE', status: inHouse ? 'IN_HOUSE' : 'RESERVED', actual_check_in_at: inHouse ? new Date(Date.now() - 1000) : null }).execute();
    await db.insertInto('bed_hold').values({ id: randomUUID(), room_stay_id: stay, room_id: roomId, bed_id: bed.id, during, active: true }).execute(); return { reservation, stay };
  });
}
const checkoutBody = (stayId: string) => ({ expectedVersion: 1, selections: [{ scope: 'ROOM', stayId, expectedStayVersion: 1, returnCardIds: [], capacityDisposition: 'RELEASE' }], occurrence: { kind: 'NOW' } });
const checkinBody = (stayId: string) => ({ expectedVersion: 1, selections: [{ scope: 'ROOM', stayId, expectedStayVersion: 1 }], occurrence: { kind: 'NOW' } });
describe('HK-01 HK-04 HK-05 actual stays and task races', () => {
  it('HK-01 HK-04 checkout source invalidates an already read cleaning version and no stale completion releases the room', async () => {
    const x = await fixture(), r = await roomBlock(x.room, true);
    const [done, departed] = await Promise.all([f.write(`/tasks/${x.task}/complete`, { expectedVersion: 1, confirmed: true }, f.cleaner), f.write(`/reservations/${r.reservation}/stays/check-out`, checkoutBody(r.stay))]);
    expect(departed.statusCode, departed.body).toBe(200); expect(done.statusCode, done.body).toBe(409); expect(['STALE_VERSION', 'TASK_ROOM_OCCUPIED']).toContain(done.json<{ code: string }>().code);
    const task = await f.app.runtime.db.selectFrom('task').selectAll().where('id', '=', x.task).executeTakeFirstOrThrow(); expect(task.status).toBe('PENDING'); expect(task.version).toBe(2);
    expect((await f.app.runtime.db.selectFrom('task_source').select('id').where('task_id', '=', x.task).execute())).toHaveLength(1);
    const stale = await f.write(`/tasks/${x.task}/complete`, { expectedVersion: 1, confirmed: true }, f.cleaner); expect(stale.json()).toMatchObject({ code: 'STALE_VERSION' });
    const doneFresh = await f.write(`/tasks/${x.task}/complete`, { expectedVersion: 2, confirmed: true }, f.cleaner); expect(doneFresh.statusCode, doneFresh.body).toBe(200);
  });
  it('HK-04 completion and next arrival serialize on the physical room without admitting through an open cleaning task', async () => {
    const x = await fixture(), r = await roomBlock(x.room, false);
    const [done, arrived] = await Promise.all([f.write(`/tasks/${x.task}/complete`, { expectedVersion: 1, confirmed: true }, f.cleaner), f.write(`/reservations/${r.reservation}/stays/check-in`, checkinBody(r.stay))]);
    expect(done.statusCode, done.body).toBe(200);
    if (arrived.statusCode !== 200) { expect(arrived.json()).toMatchObject({ code: 'STAY_CLEANING_REQUIRED' }); const retried = await f.write(`/reservations/${r.reservation}/stays/check-in`, checkinBody(r.stay)); expect(retried.statusCode, retried.body).toBe(200); }
    expect((await f.app.runtime.db.selectFrom('room_stay').select('status').where('id', '=', r.stay).executeTakeFirstOrThrow()).status).toBe('IN_HOUSE');
    expect((await f.app.runtime.db.selectFrom('task').select('status').where('id', '=', x.task).executeTakeFirstOrThrow()).status).toBe('DONE');
  });
  it('HK-05 overdue repair forbids actual arrival and generic cancellation, then completion releases only its own blocker', async () => {
    const x = await fixture('INSPECTION');
    const created = await f.write('/tasks', { roomId: x.room, expectedRoomVersion: 1, type: 'MAINTENANCE', description: '合成历史过期维修', closure: { during: { from: day(-3), to: day(-1) }, reason: '合成维修' } }); expect(created.statusCode, created.body).toBe(201);
    const task = created.json<{ task: { id: string; version: number } }>().task, r = await roomBlock(x.room, false);
    const arrived = await f.write(`/reservations/${r.reservation}/stays/check-in`, checkinBody(r.stay)); expect(arrived.statusCode, arrived.body).toBe(409); expect(arrived.json()).toMatchObject({ code: 'TASK_MAINTENANCE_BLOCKED' });
    const linked = await f.app.runtime.db.selectFrom('task').select('closure_id').where('id', '=', task.id).executeTakeFirstOrThrow();
    const cancelled = await f.write(`/closures/${linked.closure_id}/cancel`, { expectedVersion: 1, reason: '合成旁路' }); expect(cancelled.json()).toMatchObject({ code: 'TASK_CLOSURE_LINKED' });
    const done = await f.write(`/tasks/${task.id}/complete`, { expectedVersion: task.version, confirmed: true }); expect(done.statusCode, done.body).toBe(200);
    const retried = await f.write(`/reservations/${r.reservation}/stays/check-in`, checkinBody(r.stay)); expect(retried.statusCode, retried.body).toBe(200);
  });
  it('HK-06 invalid task text, malformed receipt keys and another actor cannot expose cached task data', async () => {
    const x = await fixture('INSPECTION'), key = randomUUID();
    const response = await f.write('/tasks', { roomId: x.room, expectedRoomVersion: 1, type: 'INSPECTION', description: '合成 13800000000', closure: null }, f.front, 'POST', key);
    expect(response.statusCode, response.body).toBe(400); expect(response.json()).not.toHaveProperty('details');
    const created = await f.write('/tasks', { roomId: x.room, expectedRoomVersion: 1, type: 'INSPECTION', description: '合成巡房', closure: null }, f.front, 'POST', key); expect(created.statusCode, created.body).toBe(201);
    expect((await f.read(`/tasks/operations/${key}`, f.admin)).json()).toEqual({ state: 'NOT_FOUND' });
    expect((await f.read('/tasks/operations/invalid', f.front)).json()).toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});

describe('HK-05 STAY-04 retained maintenance admission instants', () => {
  async function blockedRoom() {
    const x = await fixture('INSPECTION');
    const created = await f.write('/tasks', { roomId: x.room, expectedRoomVersion: 1, type: 'MAINTENANCE', description: '合成准入维修', closure: { during: { from: day(-3), to: day(-1) }, reason: '合成准入维修' } });
    expect(created.statusCode, created.body).toBe(201);
    return { ...x, repair: created.json<{ task: { id: string; version: number } }>().task };
  }
  it('HK-05 STAY-04 NOW move into a just-created overdue repair fails atomically and retains the source stay', async () => {
    const source = await fixture('INSPECTION'), r = await roomBlock(source.room, true), target = await blockedRoom(), targetStay = randomUUID();
    const response = await f.write(`/reservations/${r.reservation}/stays/${r.stay}/move`, { expectedVersion: 1, expectedStayVersion: 1, scope: 'ROOM', targetStayId: targetStay, targetRoomId: target.room, targetRoomVersion: 2, allocationMode: 'EXCLUSIVE', reason: '合成维修换房拒绝', occurrence: { kind: 'NOW' }, targetManualCards: [] });
    expect(response.statusCode, response.body).toBe(409); expect(response.json()).toMatchObject({ code: 'TASK_MAINTENANCE_BLOCKED' });
    expect((await f.app.runtime.db.selectFrom('room_stay').select(['status', 'actual_check_out_at']).where('id', '=', r.stay).executeTakeFirstOrThrow())).toEqual({ status: 'IN_HOUSE', actual_check_out_at: null });
    expect(await f.app.runtime.db.selectFrom('room_stay').select('id').where('id', '=', targetStay).execute()).toEqual([]);
  });
  it('HK-05 after completion a historical admission inside repair remains forbidden while its exact release instant is legal', async () => {
    const target = await blockedRoom(), r = await roomBlock(target.room, false);
    const done = await f.write(`/tasks/${target.repair.id}/complete`, { expectedVersion: target.repair.version, confirmed: true }); expect(done.statusCode, done.body).toBe(200);
    const repair = await f.app.runtime.db.selectFrom('task').select(['blocking_from', 'blocking_released_at']).where('id', '=', target.repair.id).executeTakeFirstOrThrow();
    const from = repair.blocking_from!.getTime(), release = repair.blocking_released_at!.getTime(); expect(release - from).toBeGreaterThan(1);
    const inside = new Date(from + Math.ceil((release - from) / 2) - 1).toISOString();
    const input = checkinBody(r.stay);
    const denied = await f.write(`/reservations/${r.reservation}/stays/check-in`, { ...input, occurrence: { kind: 'BACKFILL', occurredAt: inside, reason: '合成维修期间补录' } });
    expect(denied.statusCode, denied.body).toBe(409); expect(denied.json()).toMatchObject({ code: 'TASK_MAINTENANCE_BLOCKED' });
    const allowed = await f.write(`/reservations/${r.reservation}/stays/check-in`, { ...input, occurrence: { kind: 'BACKFILL', occurredAt: repair.blocking_released_at!.toISOString(), reason: '合成完成边界补录' } });
    expect(allowed.statusCode, allowed.body).toBe(200); expect(allowed.json()).toMatchObject({ cleaningTasks: [] });
  });
});
