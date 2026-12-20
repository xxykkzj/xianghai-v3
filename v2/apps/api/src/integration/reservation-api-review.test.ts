import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { businessDateAt } from '@hms/domain';
import { DraftResponseSchema, ReservationResponseSchema, RoomResponseSchema,
  type AllocationPlacement, type Reservation, type ReservationDraftInput, type RoomDetail } from '@hms/contracts';
import { createDevelopmentApplication } from '../dev-application.js';
import { CSRF_COOKIE, SESSION_COOKIE } from '../authentication.js';
import { digest } from '../security.js';

const origin = 'http://127.0.0.1:5173';
const today = businessDateAt(new Date());
const addDays = (date: string, count: number) => { const result = new Date(`${date}T00:00:00Z`); result.setUTCDate(result.getUTCDate() + count); return result.toISOString().slice(0, 10); };
const during = { from: today, to: addDays(today, 2) };
const personalData = integrationPersonalDataConfig();
type Identity = { id: string; cookie: string; csrf: string };
let app: Awaited<ReturnType<typeof createDevelopmentApplication>>;
let admin: Identity; let front: Identity;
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
  app = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: false, developmentKey: 'synthetic-allocation-session-key-at-least-32-bytes', personalData, outboxQueue: `hms.review.${randomUUID()}` });
  admin = await identity('ADMIN'); front = await identity('FRONT_DESK');
});
afterAll(async () => { await app?.close(); });

describe('M2 independent internal API review reproductions', () => {
  it('RES-03 metadata-only edit preserves existing allocation rather than silently clearing rooms', async () => {
    const f = await catalog([2]), initial = await create(2);
    const order = await allocate(initial, [placement(f.rooms[0]!, initial.members.map((member) => member.id))]);
    const draftId = randomUUID();
    const edit = await write(`/reservations/${order.id}/draft`, { draftId, expectedVersion: order.version }); expect(edit.statusCode, edit.body).toBe(200);
    const d = DraftResponseSchema.parse(edit.json()).draft;
    const changed = await write(`/reservation-drafts/${draftId}`, { expectedVersion: d.version, payload: { ...d.payload, remarks: '合成仅修改备注', members: d.payload.members.map((member) => ({ ...member, document: { action: 'KEEP' } })) } }, front, 'PUT');
    expect(changed.statusCode, changed.body).toBe(200); const edited = DraftResponseSchema.parse(changed.json()).draft;
    const result = await write(`/reservations/${order.id}`, { expectedVersion: order.version, draftId, draftVersion: edited.version }, front, 'PUT'); expect(result.statusCode, result.body).toBe(200);
    const saved = ReservationResponseSchema.parse(result.json()).reservation;
    expect(saved.remarks).toBe('合成仅修改备注'); expect(activeStays(saved).map((stay) => stay.id)).toEqual(activeStays(order).map((stay) => stay.id));
    expect(saved.unassignedMemberIds).toEqual([]); await assertClaims(saved, 2, 2);
  });
  it('RES-02 a consumed ordinary create draft cannot report walk-in success without admitting anyone', async () => {
    const f = await catalog([1]), order = await create(1);
    const draft = await app.runtime.db.selectFrom('reservation_draft').selectAll().where('reservation_id', '=', order.id).where('actor_id', '=', front.id).executeTakeFirstOrThrow();
    const response = await write('/walk-ins', { draftId: draft.id, draftVersion: draft.version, placements: [placement(f.rooms[0]!, [order.members[0]!.id])] });
    expect(response.statusCode, response.body).toBe(409); expect(response.json()).toMatchObject({ code: 'RESERVATION_STATE_CONFLICT' });
    const unchanged = await getOrder(order.id); expect(unchanged.version).toBe(order.version); expect(activeStays(unchanged)).toEqual([]);
  });
  it('INV-L revoked staff cannot read an operation receipt or replay its earlier successful write', async () => {
    const actor = await identity('FRONT_DESK'), key = randomUUID(), draftId = randomUUID();
    const body = { expectedVersion: 0, payload: { source: 'FRONT_DESK', mode: 'PERSON', during, contact: null, referrer: null, remarks: '合成权限回执', members: [] } };
    const saved = await write(`/reservation-drafts/${draftId}`, body, actor, 'PUT', key); expect(saved.statusCode, saved.body).toBe(200);
    expect((await read(`/reservation-operations/${key}`, actor)).json()).toMatchObject({ state: 'COMPLETED', status: 200 });
    await app.runtime.db.deleteFrom('staff_role').where('staff_id', '=', actor.id).execute();
    expect((await read(`/reservation-operations/${key}`, actor)).statusCode).toBe(403);
    expect((await write(`/reservation-drafts/${draftId}`, body, actor, 'PUT', key)).statusCode).toBe(403);
    expect((await read(`/reservation-drafts/${draftId}`, actor)).statusCode).toBe(403);
  });
  it('INV-03 actual unreturned admission blocks today but permits maintenance after its finite planned departure', async () => {
    const f = await catalog([1]), draftId = randomUUID(), memberId = randomUUID();
    const payload = { source: 'WALK_IN', mode: 'PERSON', during, contact: null, referrer: null, remarks: '', members: [{ id: memberId, personId: null, name: '合成未来维修住客', gender: 'MALE', phone: null, document: { action: 'CLEAR' } }] };
    const created = await write(`/reservation-drafts/${draftId}`, { expectedVersion: 0, payload }, front, 'PUT'); expect(created.statusCode, created.body).toBe(200);
    const draft = DraftResponseSchema.parse(created.json()).draft;
    const admitted = await write('/walk-ins', { draftId, draftVersion: draft.version, placements: [placement(f.rooms[0]!, [memberId])] }); expect(admitted.statusCode, admitted.body).toBe(201);
    const current = await write(`/rooms/${f.rooms[0]!.id}/closures`, { expectedVersion: f.rooms[0]!.version, during: { from: today, to: addDays(today, 1) }, type: 'MAINTENANCE', reason: '合成今日维修' }, admin);
    expect(current.statusCode, current.body).toBe(409);
    const future = await write(`/rooms/${f.rooms[0]!.id}/closures`, { expectedVersion: f.rooms[0]!.version, during: { from: during.to, to: addDays(during.to, 2) }, type: 'MAINTENANCE', reason: '合成未来维修' }, admin);
    expect(future.statusCode, future.body).toBe(201); expect((await getRoom(f.rooms[0]!.id)).closures).toHaveLength(1);
  });
  it('INV-C two walk-ins for one existing person reject the loser without a lock-upgrade deadlock', async () => {
    const f = await catalog([1, 1]), personId = randomUUID();
    await app.runtime.db.insertInto('person').values({ id: personId, name: '合成同客档并发', gender: 'MALE', phone: null }).execute();
    const actors = await Promise.all([identity('FRONT_DESK'), identity('FRONT_DESK')]);
    const drafts: (ReturnType<typeof DraftResponseSchema.parse>['draft'] & { memberId: string })[] = [];
    for (const actor of actors) {
      const draftId = randomUUID(), memberId = randomUUID();
      const response = await write(`/reservation-drafts/${draftId}`, { expectedVersion: 0, payload: { source: 'WALK_IN', mode: 'PERSON', during, contact: null, referrer: null, remarks: '', members: [{ id: memberId, personId, name: '合成同客档并发', gender: 'MALE', phone: null, document: { action: 'CLEAR' } }] } }, actor, 'PUT');
      expect(response.statusCode, response.body).toBe(200); drafts.push({ ...DraftResponseSchema.parse(response.json()).draft, memberId });
    }
    const blocker = await app.runtime.pool.connect(); await blocker.query('BEGIN');
    await blocker.query('SELECT id FROM person WHERE id=$1 FOR NO KEY UPDATE', [personId]);
    const pid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
    const pending = Promise.all(actors.map((actor, index) => write('/walk-ins', { draftId: drafts[index]!.id, draftVersion: drafts[index]!.version, placements: [placement(f.rooms[index]!, [drafts[index]!.memberId])] }, actor)));
    let blocked = 0;
    try {
      for (let attempt = 0; attempt < 70; attempt++) {
        const observation = await app.runtime.pool.query<{ amount: number }>('WITH RECURSIVE waiting AS (SELECT pid,pg_blocking_pids(pid) blockers FROM pg_stat_activity), blocked(pid) AS (SELECT pid FROM waiting WHERE $1 = ANY(blockers) UNION SELECT waiting.pid FROM waiting JOIN blocked ON blocked.pid = ANY(waiting.blockers)) SELECT count(*)::int AS amount FROM blocked', [pid]);
        blocked = observation.rows[0]!.amount; if (blocked >= 2) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    } finally { await blocker.query('ROLLBACK'); blocker.release(); }
    const results = await pending;
    expect(blocked).toBe(2); expect(results.map((result) => result.statusCode).sort(), results.map((result) => result.body).join('\n')).toEqual([201, 409]);
    expect(results.find((result) => result.statusCode === 409)!.json()).toMatchObject({ code: 'PERSON_STAY_CONFLICT' });
    expect(await app.runtime.db.selectFrom('room_stay_occupant').select('id').where('person_id', '=', personId).where('active', '=', true).where('actual_check_in_at', 'is not', null).execute()).toHaveLength(1);
  });
});
