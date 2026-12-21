import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { sql } from 'kysely';
import { AllocationPreviewResponseSchema, DraftResponseSchema, FloorRoomsResponseSchema, ReservationResponseSchema, RoomResponseSchema,
  type AllocationPlacement, type Reservation, type ReservationDraftInput, type RoomDetail } from '@hms/contracts';
import { createDevelopmentApplication } from '../dev-application.js';
import { CSRF_COOKIE, SESSION_COOKIE } from '../authentication.js';
import { digest } from '../security.js';

const origin = 'http://127.0.0.1:5173';
const during = { from: '2099-10-02', to: '2099-10-04' };
const personalData = integrationPersonalDataConfig();
type Identity = { id: string; cookie: string; csrf: string };
let app: Awaited<ReturnType<typeof createDevelopmentApplication>>;
let admin: Identity; let front: Identity; let desks: Identity[];
async function identity(role: 'ADMIN' | 'FRONT_DESK'): Promise<Identity> {
  const id = randomUUID(), token = randomUUID(), csrf = randomUUID();
  await app.runtime.db.transaction().execute(async (db) => {
    await db.insertInto('staff').values({ id, name: `合成分房测试${role}`, dingtalk_user_id: null }).execute();
    await db.insertInto('staff_role').values({ staff_id: id, role }).execute();
    await db.insertInto('session').values({ id: randomUUID(), staff_id: id, token_hash: digest(token), csrf_hash: digest(csrf), expires_at: new Date(Date.now() + 3_600_000) }).execute();
  });
  return { id, csrf, cookie: `${SESSION_COOKIE}=${token}; ${CSRF_COOKIE}=${csrf}` };
}
function write(url: string, payload: object, who = front, method: 'POST' | 'PUT' = 'POST', key = randomUUID()) {
  return app.app.inject({ method, url: `/api${url}`, payload, headers: { cookie: who.cookie, origin, 'x-csrf-token': who.csrf, 'idempotency-key': key } });
}
function read(url: string, who = front) { return app.app.inject({ url: `/api${url}`, headers: { cookie: who.cookie } }); }
async function catalog(capacities: number[]) {
  const suffix = syntheticLabel();
  const br = await write('/buildings', { name: `合成分房楼${suffix}`, keyMode: 'NONE' }, admin); expect(br.statusCode, br.body).toBe(201);
  const building = br.json<{ building: { id: string } }>().building;
  const fr = await write('/floors', { buildingId: building.id, name: '合成一层', sortOrder: 1 }, admin); expect(fr.statusCode, fr.body).toBe(201);
  const floor = fr.json<{ floor: { id: string } }>().floor;
  const rooms: RoomDetail[] = [];
  for (const [index, capacity] of capacities.entries()) {
    const tr = await write('/room-types', { name: `合成${capacity}床${suffix}-${index}`, defaultBedCount: capacity, genderPolicy: 'ANY', referencePriceCents: null }, admin); expect(tr.statusCode, tr.body).toBe(201);
    const rr = await write('/rooms', { buildingId: building.id, floorId: floor.id, roomTypeId: tr.json<{ roomType: { id: string } }>().roomType.id,
      number: `合成${index + 1}室`, kind: 'GUEST', genderPolicyOverride: null, lockCode: null, tags: [], position: null }, admin); expect(rr.statusCode, rr.body).toBe(201);
    rooms.push(RoomResponseSchema.parse(rr.json()).room);
  }
  return { building, floor, rooms };
}
async function create(count = 3, who = front, genders?: ('MALE' | 'FEMALE')[]): Promise<Reservation> {
  const draftId = randomUUID();
  const payload: ReservationDraftInput = { source: 'FRONT_DESK', mode: 'PERSON', during, contact: null, referrer: null, remarks: '合成 HTTP 分房验收',
    members: Array.from({ length: count }, (_, index) => ({ id: randomUUID(), personId: null, name: `合成分房访客${index + 1}`, gender: genders?.[index] ?? 'MALE', phone: null, document: { action: 'CLEAR' } })) };
  const draft = await write(`/reservation-drafts/${draftId}`, { expectedVersion: 0, payload }, who, 'PUT'); expect(draft.statusCode, draft.body).toBe(200);
  const saved = DraftResponseSchema.parse(draft.json()).draft;
  const result = await write('/reservations', { draftId, draftVersion: saved.version }, who); expect(result.statusCode, result.body).toBe(201);
  return ReservationResponseSchema.parse(result.json()).reservation;
}
function placement(room: RoomDetail, memberIds: string[], allocationMode: 'EXCLUSIVE' | 'SHARED' = 'EXCLUSIVE'): AllocationPlacement {
  return { clientId: randomUUID(), mode: 'PERSON', roomId: room.id, roomVersion: room.version, during, allocationMode, memberIds };
}
async function allocate(order: Reservation, placements: AllocationPlacement[], who = front) {
  const response = await write(`/reservations/${order.id}/allocation/commit`, { expectedVersion: order.version, placements }, who);
  expect(response.statusCode, response.body).toBe(200);
  return ReservationResponseSchema.parse(response.json()).reservation;
}
async function getOrder(id: string) { const result = await read(`/reservations/${id}`); expect(result.statusCode, result.body).toBe(200); return ReservationResponseSchema.parse(result.json()).reservation; }
async function getRoom(id: string) { const result = await read(`/rooms/${id}`, admin); expect(result.statusCode, result.body).toBe(200); return RoomResponseSchema.parse(result.json()).room; }
const activeStays = (order: Reservation) => order.stays.filter((stay) => stay.status === 'RESERVED' || stay.status === 'IN_HOUSE');
async function assertClaims(order: Reservation, expectedPeople: number, expectedBeds: number) {
  const stays = activeStays(order); const ids = stays.map((stay) => stay.id);
  const occupants = ids.length ? await app.runtime.db.selectFrom('room_stay_occupant').selectAll().where('room_stay_id', 'in', ids).where('active', '=', true).execute() : [];
  const holds = ids.length ? await app.runtime.db.selectFrom('bed_hold').selectAll().where('room_stay_id', 'in', ids).where('active', '=', true).execute() : [];
  const personHolds = occupants.length ? await app.runtime.db.selectFrom('person_hold').selectAll().where('occupant_id', 'in', occupants.map((occupant) => occupant.id)).where('active', '=', true).execute() : [];
  expect(occupants).toHaveLength(expectedPeople); expect(personHolds).toHaveLength(expectedPeople); expect(holds).toHaveLength(expectedBeds);
  expect(new Set(occupants.map((occupant) => occupant.member_id)).size).toBe(expectedPeople);
  expect(new Set(holds.map((hold) => hold.bed_id)).size).toBe(expectedBeds);
}
beforeAll(async () => {
  app = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: false, developmentKey: 'synthetic-allocation-session-key-at-least-32-bytes', personalData, outboxQueue: `hms.allocation.${randomUUID()}` });
  admin = await identity('ADMIN'); desks = await Promise.all(Array.from({ length: 5 }, () => identity('FRONT_DESK'))); front = desks[0]!;
});
afterAll(async () => { await app?.close(); });

describe('ALLOC-01/03 four manual arrangements through real HTTP and PostgreSQL', () => {
  it.each([
    { label: 'three single rooms', beds: [1, 1, 1], groups: [[0], [1], [2]], claims: 3 },
    { label: 'one three-bed room', beds: [3], groups: [[0, 1, 2]], claims: 3 },
    { label: 'one exclusive four-bed room', beds: [4], groups: [[0, 1, 2]], claims: 4 },
    { label: 'two two-bed rooms', beds: [2, 2], groups: [[0, 1], [2]], claims: 4 },
  ])('ALLOC-01 $label saves once with conserved members and matching floor statistics', async ({ beds, groups, claims }) => {
    const f = await catalog(beds), order = await create();
    const saved = await allocate(order, groups.map((indices, index) => placement(f.rooms[index]!, indices.map((member) => order.members[member]!.id))));
    expect(activeStays(saved)).toHaveLength(groups.length); expect(saved.members).toHaveLength(3); expect(saved.unassignedMemberIds).toEqual([]);
    expect(activeStays(saved).map((stay) => stay.memberIds.length).sort()).toEqual(groups.map((group) => group.length).sort());
    await assertClaims(saved, 3, claims);
    const response = await read(`/floors/${f.floor.id}/rooms?date=${during.from}`);
    expect(response.statusCode, response.body).toBe(200);
    const summary = FloorRoomsResponseSchema.parse(response.json());
    expect(summary.totals).toMatchObject({ rooms: beds.length, beds: beds.reduce((sum, count) => sum + count, 0), held: beds.length, heldBeds: claims, inHouse: 0, people: 0 });
    for (const room of summary.rooms) expect(room.state.baseState).toBe('HELD');
  });
  it('ALLOC-03 an exclusive spare bed stays blocked; shared spare bed accepts exactly one same-gender outsider', async () => {
    for (const mode of ['EXCLUSIVE', 'SHARED'] as const) {
      const f = await catalog([4]), first = await create(), outsider = await create(1), room = f.rooms[0]!;
      const saved = await allocate(first, [placement(room, first.members.map((member) => member.id), mode)]);
      expect(activeStays(saved)).toHaveLength(1);
      expect(saved.members).toHaveLength(3);
      expect(activeStays(saved)[0]?.heldBedIds).toHaveLength(mode === 'EXCLUSIVE' ? 4 : 3);
      const attempted = await write(`/reservations/${outsider.id}/allocation/commit`, { expectedVersion: outsider.version, placements: [placement(room, [outsider.members[0]!.id], 'SHARED')] });
      if (mode === 'EXCLUSIVE') { expect(attempted.statusCode, attempted.body).toBe(409); expect(attempted.json()).toMatchObject({ code: 'ALLOCATION_CONFLICT' }); await assertClaims(saved, 3, 4); }
      else { expect(attempted.statusCode, attempted.body).toBe(200); await assertClaims(ReservationResponseSchema.parse(attempted.json()).reservation, 1, 1); await assertClaims(saved, 3, 3); }
    }
  });
  it('ALLOC-02 gender and capacity rejections include reasons and leave the entire proposal unapplied', async () => {
    const f = await catalog([3, 1]), tooMany = await create(4), mixed = await create(2, front, ['MALE', 'FEMALE']);
    for (const [order, rows, code] of [
      [tooMany, [placement(f.rooms[0]!, tooMany.members.map((member) => member.id))], 'ALLOCATION_CAPACITY'],
      [mixed, [placement(f.rooms[0]!, mixed.members.map((member) => member.id))], 'ALLOCATION_GENDER'],
    ] as const) {
      const response = await write(`/reservations/${order.id}/allocation/commit`, { expectedVersion: order.version, placements: rows });
      expect(response.statusCode, response.body).toBe(409); expect(response.json()).toMatchObject({ code, details: { issues: expect.arrayContaining([expect.objectContaining({ code, roomId: f.rooms[0]!.id })]) } });
      expect(activeStays(await getOrder(order.id))).toHaveLength(0);
    }
  });
});

describe('ALLOC-04/05/07 complete plans and persistent inventory facts', () => {
  it('ALLOC-05 partially assigns without dropping anyone, then merges the complete plan and releases old claims', async () => {
    const f = await catalog([1, 1, 3]), initial = await create();
    const partial = await allocate(initial, [placement(f.rooms[0]!, [initial.members[0]!.id])]);
    expect(partial.members).toHaveLength(3); expect(new Set(partial.unassignedMemberIds)).toEqual(new Set(initial.members.slice(1).map((member) => member.id)));
    const split = await allocate(partial, [placement(f.rooms[0]!, [initial.members[0]!.id]), placement(f.rooms[1]!, [initial.members[1]!.id])]);
    expect(split.unassignedMemberIds).toEqual([initial.members[2]!.id]); const replacedIds = activeStays(split).map((stay) => stay.id);
    const merged = await allocate(split, [placement(f.rooms[2]!, initial.members.map((member) => member.id))]);
    expect(activeStays(merged)).toHaveLength(1); expect(merged.unassignedMemberIds).toEqual([]); await assertClaims(merged, 3, 3);
    for (const id of replacedIds) expect(merged.stays.find((stay) => stay.id === id)?.status).toBe('REPLACED');
    expect(await app.runtime.db.selectFrom('bed_hold').select('id').where('room_stay_id', 'in', replacedIds).where('active', '=', true).execute()).toEqual([]);
    const later = await create(2); await allocate(later, [placement(f.rooms[0]!, [later.members[0]!.id]), placement(f.rooms[1]!, [later.members[1]!.id])]);
  });
  it('ALLOC-04 quick proposals do not save; three shortcut shapes remain editable before commit', async () => {
    const f = await catalog([1, 1, 1, 3]), order = await create();
    for (const strategy of ['EACH_PERSON', 'ALL_TOGETHER', 'GROUP_SIZE'] as const) {
      const response = await write(`/reservations/${order.id}/allocation/recommend`, { expectedVersion: order.version, strategy, memberIds: order.members.map((member) => member.id), during,
        ...(strategy === 'GROUP_SIZE' ? { groupSize: 2 } : {}), preferredRoomTypeId: f.rooms[strategy === 'ALL_TOGETHER' ? 3 : 0]!.roomTypeId, preferredTags: [] });
      expect(response.statusCode, response.body).toBe(200);
      const preview = AllocationPreviewResponseSchema.parse(response.json()); expect(preview.allowed, response.body).toBe(true);
      expect(preview.placements.flatMap((row) => row.mode === 'PERSON' ? row.memberIds : []).sort()).toEqual(order.members.map((member) => member.id).sort());
      expect(preview.placements.map((row) => row.bedAssignments.length).sort()).toEqual(strategy === 'EACH_PERSON' ? [1, 1, 1] : strategy === 'ALL_TOGETHER' ? [3] : [1, 2]);
      expect(activeStays(await getOrder(order.id))).toHaveLength(0);
    }
    await allocate(order, [placement(f.rooms[3]!, order.members.map((member) => member.id), 'SHARED')]);
  });
  it('ALLOC-07 adding pending members and replacing the target plan never excludes already in-house claims', async () => {
    const f = await catalog([2, 2]), order = await create();
    let current = await allocate(order, [placement(f.rooms[0]!, [order.members[0]!.id])]);
    const actualStay = activeStays(current)[0]!;
    await app.runtime.db.transaction().execute(async (db) => {
      await db.updateTable('room_stay').set({ status: 'IN_HOUSE', actual_check_in_at: new Date('2099-10-02T04:00:00Z') }).where('id', '=', actualStay.id).execute();
      await db.updateTable('room_stay_occupant').set({ actual_check_in_at: new Date('2099-10-02T04:00:00Z') }).where('room_stay_id', '=', actualStay.id).execute();
    });
    current = await getOrder(order.id);
    const conflict = await write(`/reservations/${order.id}/allocation/commit`, { expectedVersion: current.version, placements: [placement(f.rooms[1]!, order.members.map((member) => member.id))] });
    expect(conflict.statusCode, conflict.body).toBe(409);
    current = await allocate(current, [placement(f.rooms[1]!, order.members.slice(1).map((member) => member.id))]);
    expect(current.stays.find((stay) => stay.id === actualStay.id)?.status).toBe('IN_HOUSE'); await assertClaims(current, 3, 4);
    const cleared = await allocate(current, []);
    expect(activeStays(cleared).map((stay) => stay.id)).toEqual([actualStay.id]);
    expect(new Set(cleared.unassignedMemberIds)).toEqual(new Set(order.members.slice(1).map((member) => member.id))); await assertClaims(cleared, 1, 2);
  });
  it('INV-03 stop-use conflict is atomic and a prior closure blocks the entire allocation proposal', async () => {
    const f = await catalog([2, 2]), order = await create(2);
    const saved = await allocate(order, [placement(f.rooms[0]!, [order.members[0]!.id])]);
    const blockedClosure = await write(`/rooms/${f.rooms[0]!.id}/closures`, { expectedVersion: f.rooms[0]!.version, during, type: 'MAINTENANCE', reason: '合成重叠维修' }, admin);
    expect(blockedClosure.statusCode, blockedClosure.body).toBe(409); expect(blockedClosure.json()).toMatchObject({ code: 'ROOM_CLOSURE_CONFLICT' });
    expect((await getRoom(f.rooms[0]!.id)).closures).toEqual([]);
    const closure = await write(`/rooms/${f.rooms[1]!.id}/closures`, { expectedVersion: f.rooms[1]!.version, during, type: 'MAINTENANCE', reason: '合成预先维修' }, admin); expect(closure.statusCode, closure.body).toBe(201);
    const closedRoom = await getRoom(f.rooms[1]!.id);
    const failed = await write(`/reservations/${order.id}/allocation/commit`, { expectedVersion: saved.version, placements: [placement(f.rooms[0]!, [order.members[0]!.id]), placement(closedRoom, [order.members[1]!.id])] });
    expect(failed.statusCode, failed.body).toBe(409); expect(failed.json()).toMatchObject({ code: 'ALLOCATION_CLOSED' });
    const unchanged = await getOrder(order.id); expect(unchanged.version).toBe(saved.version); expect(activeStays(unchanged).map((stay) => stay.id)).toEqual(activeStays(saved).map((stay) => stay.id)); await assertClaims(unchanged, 1, 2);
  });
  it('INV-A INV-02 removing an unused shared bed preserves the occupant identity and remaining claim', async () => {
    const f = await catalog([2]), order = await create(1), room = f.rooms[0]!;
    const assigned = await allocate(order, [placement(room, [order.members[0]!.id], 'SHARED')]);
    const usedBedId = activeStays(assigned)[0]!.bedAssignments[0]!.bedId;
    const usedBed = room.beds.find((bed) => bed.id === usedBedId)!;
    const before = await app.runtime.db.selectFrom('room_stay_occupant').selectAll().where('reservation_id', '=', order.id).executeTakeFirstOrThrow();
    const reduced = await write(`/rooms/${room.id}/beds`, { expectedVersion: room.version, beds: [usedBed] }, admin, 'PUT');
    expect(reduced.statusCode, reduced.body).toBe(200); const currentRoom = RoomResponseSchema.parse(reduced.json()).room;
    expect(currentRoom.beds).toEqual([usedBed]); await assertClaims(await getOrder(order.id), 1, 1);
    expect(await app.runtime.db.selectFrom('room_stay_occupant').selectAll().where('id', '=', before.id).executeTakeFirstOrThrow()).toEqual(before);
    const outsider = await create(1);
    const conflict = await write(`/reservations/${outsider.id}/allocation/commit`, { expectedVersion: outsider.version, placements: [placement(currentRoom, [outsider.members[0]!.id], 'SHARED')] });
    expect(conflict.statusCode, conflict.body).toBe(409); expect(conflict.json()).toMatchObject({ code: 'ALLOCATION_CAPACITY' });
  });
  it('INV-A INV-02 add-bed expands every active exclusive hold atomically; held bed removal rolls back', async () => {
    const f = await catalog([2]), order = await create(1), room = f.rooms[0]!;
    let saved = await allocate(order, [placement(room, [order.members[0]!.id])]);
    const extra = await write(`/rooms/${room.id}/beds`, { expectedVersion: room.version, beds: [...room.beds, { label: '合成加床' }] }, admin, 'PUT');
    expect(extra.statusCode, extra.body).toBe(200); const expanded = RoomResponseSchema.parse(extra.json()).room; expect(expanded.beds).toHaveLength(3);
    saved = await getOrder(saved.id); await assertClaims(saved, 1, 3);
    const removed = await write(`/rooms/${room.id}/beds`, { expectedVersion: expanded.version, beds: expanded.beds.slice(1) }, admin, 'PUT');
    expect(removed.statusCode, removed.body).toBe(409); expect(removed.json()).toMatchObject({ code: 'BED_IN_USE' });
    const unchanged = await getRoom(room.id); expect(unchanged.version).toBe(expanded.version); expect(unchanged.beds).toEqual(expanded.beds); await assertClaims(await getOrder(saved.id), 1, 3);
  });
});

describe('ALLOC-08 five independent authenticated front desks', () => {
  it('ALLOC-08 INV-G five actors wait concurrently on the room lock; one commits and four receive actionable conflicts', async () => {
    const f = await catalog([2]), room = f.rooms[0]!;
    expect(new Set(desks.map((desk) => desk.id)).size).toBe(5);
    const orders = await Promise.all(desks.map((desk) => create(1, desk)));
    const poolState = () => ({ total: app.runtime.pool.totalCount, idle: app.runtime.pool.idleCount, waiting: app.runtime.pool.waitingCount, max: app.runtime.pool.options.max });
    const initialPool = poolState();
    const blocker = await app.runtime.pool.connect();
    const observer = await app.runtime.pool.connect().catch((error: unknown) => { blocker.release(); throw error; }); let blocked = 0; let attempts = 0;
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    const requests: { desk: number; state: 'PENDING' | 'FULFILLED' | 'REJECTED'; status: number | null; code: string | null; elapsedMs: number | null }[] = desks.map((_, desk) => ({ desk, state: 'PENDING', status: null, code: null, elapsedMs: null }));
    const safeCode = (value: unknown): string | null => {
      if (typeof value !== 'object' || value === null || !('code' in value)) return null;
      return typeof value.code === 'string' && /^[A-Z0-9_]{1,80}$/.test(value.code) ? value.code : null;
    };
    const observations: { elapsedMs: number; blocked: number; pool: ReturnType<typeof poolState> }[] = [];
    let beforeRelease: unknown = null;
    let pid = 0; let observerPid = 0;
    try {
      await blocker.query('BEGIN'); await blocker.query('SELECT id FROM room WHERE id=$1 FOR UPDATE', [room.id]);
      pid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      observerPid = (await observer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
    } catch (error) {
      try { await blocker.query('ROLLBACK'); } finally { blocker.release(); observer.release(); }
      throw error;
    }
    const keys = desks.map(() => randomUUID());
    const bodies = orders.map((order) => ({ expectedVersion: order.version, placements: [placement(room, [order.members[0]!.id])] }));
    const pending = Promise.allSettled(desks.map((desk, index) => Promise.resolve(write(`/reservations/${orders[index]!.id}/allocation/commit`, bodies[index]!, desk, 'POST', keys[index])).then((response) => {
      let code: string | null = null; try { code = safeCode(response.json<unknown>()); } catch { /* A non-JSON rejection still records its HTTP status. */ }
      requests[index] = { desk: index, state: 'FULFILLED', status: response.statusCode, code, elapsedMs: elapsed() }; return response;
    }, (error: unknown) => {
      requests[index] = { desk: index, state: 'REJECTED', status: null, code: safeCode(error) ?? 'REQUEST_REJECTED', elapsedMs: elapsed() }; throw error;
    })));
    try {
      for (let attempt = 0; attempt < 150; attempt++) {
        attempts = attempt + 1;
        const observation = await observer.query<{ amount: number }>('WITH RECURSIVE waiting AS (SELECT pid,pg_blocking_pids(pid) blockers FROM pg_stat_activity), blocked(pid) AS (SELECT pid FROM waiting WHERE $1 = ANY(blockers) UNION SELECT waiting.pid FROM waiting JOIN blocked ON blocked.pid = ANY(waiting.blockers)) SELECT count(*)::int AS amount FROM blocked', [pid]);
        blocked = observation.rows[0]!.amount;
        if (observations.at(-1)?.blocked !== blocked) observations.push({ elapsedMs: elapsed(), blocked, pool: poolState() });
        if (blocked === 5) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    } finally {
      try {
        if (blocked !== 5) {
          const snapshot = { elapsedMs: elapsed(), attempts, blockerPid: pid, observerPid, blocked, initialPool, pool: poolState(), requests: requests.map((request) => ({ ...request })), observations };
          try {
            const activity = await observer.query(`SELECT pid,state,wait_event_type,wait_event,backend_start,xact_start,query_start,state_change,pg_blocking_pids(pid) AS blockers,
              CASE WHEN pid=$1 THEN 'BLOCKER' WHEN pid=$2 THEN 'OBSERVER'
                WHEN query ILIKE '%"room"%' AND query ILIKE '%for update%' THEN 'ROOM_LOCK'
                WHEN query ILIKE '%"staff"%' AND query ILIKE '%for update%' THEN 'ACTOR_LOCK'
                WHEN query ILIKE '%"building"%' AND query ILIKE '%for share%' THEN 'BUILDING_LOCK'
                WHEN query ILIKE '%"floor"%' AND query ILIKE '%for share%' THEN 'FLOOR_LOCK'
                WHEN query ILIKE '%"room_type"%' AND query ILIKE '%for share%' THEN 'ROOM_TYPE_LOCK'
                WHEN query ILIKE '%"session"%' THEN 'AUTH_SESSION'
                WHEN query ILIKE '%"staff_role"%' THEN 'AUTH_ROLE'
                WHEN query ILIKE '%"idempotency"%' THEN 'IDEMPOTENCY'
                WHEN query ILIKE '%"reservation"%' THEN 'RESERVATION'
                WHEN query ILIKE '%m0_jobs%' THEN 'QUEUE'
                WHEN query ILIKE 'begin%' THEN 'BEGIN' WHEN query ILIKE 'commit%' THEN 'COMMIT'
                ELSE 'OTHER' END AS query_kind
              FROM pg_stat_activity WHERE datname=current_database() AND backend_type='client backend' ORDER BY pid`, [pid, observerPid]);
            const locks = await observer.query(`SELECT l.pid,l.locktype,l.relation::regclass::text AS relation,l.mode,l.granted,l.transactionid::text AS transactionid,l.virtualxid,l.tuple,l.page
              FROM pg_locks l WHERE l.pid IN (SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND backend_type='client backend')
              ORDER BY l.pid,l.granted,l.locktype,l.relation,l.mode`);
            beforeRelease = { ...snapshot, activity: activity.rows, locks: locks.rows };
          } catch (error) { beforeRelease = { ...snapshot, diagnosticCode: safeCode(error) ?? 'DIAGNOSTIC_QUERY_FAILED' }; }
        }
      } finally { try { await blocker.query('ROLLBACK'); } finally { blocker.release(); observer.release(); } }
    }
    const settled = await pending;
    const diagnostic = JSON.stringify({ beforeRelease, afterRelease: { elapsedMs: elapsed(), pool: poolState(), requests } });
    expect(blocked, `Five different staff transactions must reach the room concurrently; one actor lock must not serialize the test. ${diagnostic}`).toBe(5);
    const results = settled.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
    expect(results, `All five HTTP requests must settle successfully at transport level. ${diagnostic}`).toHaveLength(5);
    expect(results.filter((result) => result.statusCode === 200)).toHaveLength(1);
    const rejected = results.filter((result) => result.statusCode !== 200); expect(rejected).toHaveLength(4);
    for (const result of rejected) { expect(result.statusCode, result.body).toBe(409); expect(result.json()).toMatchObject({ code: 'ALLOCATION_CONFLICT' }); }
    const winner = results.findIndex((result) => result.statusCode === 200);
    const replay = await write(`/reservations/${orders[winner]!.id}/allocation/commit`, bodies[winner]!, desks[winner]!, 'POST', keys[winner]);
    expect(replay.statusCode, replay.body).toBe(200); expect(replay.json()).toEqual(results[winner]!.json());
    const committed = await app.runtime.db.selectFrom('room_stay').selectAll().where('room_id', '=', room.id).where('active', '=', true).execute(); expect(committed).toHaveLength(1);
    const audit = await app.runtime.db.selectFrom('audit_event').selectAll().where('entity_id', 'in', orders.map((order) => order.id)).where('action', '=', 'reservation.allocated').execute(); expect(audit).toHaveLength(1);
    const events = await app.runtime.db.selectFrom('outbox').selectAll().where(sql<boolean>`payload->>'operationKey' = ANY(${sql.val(keys)}::text[])`).execute(); expect(events).toHaveLength(1);
  });
});

it('RES-01 ALLOC-03: an empty FRONT_DESK room block has no invented people and exclusively holds every bed', async()=>{
 const {rooms}=await catalog([3]);const room=rooms[0]!;const draftId=randomUUID();
 const peopleBefore=await app.runtime.db.selectFrom('person').select(({fn})=>fn.countAll<string>().as('count')).executeTakeFirstOrThrow();
 const input={source:'FRONT_DESK',mode:'ROOM_BLOCK',during,team:null,contact:null,referrer:null,remarks:'',members:[]};
 const draft=await write('/reservation-drafts/'+draftId,{expectedVersion:0,payload:input},front,'PUT');
 expect(draft.statusCode,draft.body).toBe(200);
 const created=await write('/reservations',{draftId,draftVersion:DraftResponseSchema.parse(draft.json()).draft.version});
 expect(created.statusCode,created.body).toBe(201);const order=ReservationResponseSchema.parse(created.json()).reservation;
 expect(order.team).toBeNull();expect(order.members).toEqual([]);
 const missingGender=await write('/reservations/'+order.id+'/allocation/commit',{expectedVersion:order.version,placements:[{clientId:randomUUID(),mode:'ROOM_BLOCK',roomId:room.id,roomVersion:room.version,during,allocationMode:'EXCLUSIVE'}]});
 expect(missingGender.statusCode).toBe(400);
 const allocated=await allocate(order,[{clientId:randomUUID(),mode:'ROOM_BLOCK',roomId:room.id,roomVersion:room.version,during,allocationMode:'EXCLUSIVE',gender:'MALE'}]);
 expect(allocated.members).toEqual([]);expect(allocated.stays[0]?.memberIds).toEqual([]);expect(allocated.stays[0]?.heldBedIds).toHaveLength(3);
 await assertClaims(allocated,0,3);
 const peopleAfter=await app.runtime.db.selectFrom('person').select(({fn})=>fn.countAll<string>().as('count')).executeTakeFirstOrThrow();
 expect(peopleAfter).toEqual(peopleBefore);
 const competitor=await create(1);
 const collision=await write('/reservations/'+competitor.id+'/allocation/commit',{expectedVersion:competitor.version,placements:[placement(await getRoom(room.id),competitor.members.map(m=>m.id),'SHARED')]});
 expect(collision.statusCode).toBe(409);await assertClaims(allocated,0,3);
});
