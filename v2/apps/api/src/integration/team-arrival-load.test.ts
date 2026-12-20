import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { writeFile } from 'node:fs/promises';
import { arch, platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  AllocationPreviewResponseSchema, DraftResponseSchema, ReservationResponseSchema,
  type AllocationPlacement, type Reservation, type ReservationDraftInput,
} from '@hms/contracts';
import { createDevelopmentApplication } from '../dev-application.js';
import { CSRF_COOKIE, SESSION_COOKIE } from '../authentication.js';
import { digest } from '../security.js';

const origin = 'http://127.0.0.1:5173';
const day = (offset: number) => new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10);
const during = { from: day(0), to: day(3) };
const retryLimit = 30;
type Desk = { id: string; csrf: string; cookie: string };
let app: Awaited<ReturnType<typeof createDevelopmentApplication>>;
let desks: Desk[];
async function desk(): Promise<Desk> {
  const id = randomUUID(), token = randomUUID(), csrf = randomUUID();
  await app.runtime.db.transaction().execute(async db => {
    await db.insertInto('staff').values({ id, name: `合成报到前台${id.slice(0, 8)}`, dingtalk_user_id: null }).execute();
    await db.insertInto('staff_role').values({ staff_id: id, role: 'FRONT_DESK' }).execute();
    await db.insertInto('session').values({ id: randomUUID(), staff_id: id, token_hash: digest(token), csrf_hash: digest(csrf), expires_at: new Date(Date.now() + 3600000) }).execute();
  });
  return { id, csrf, cookie: `${SESSION_COOKIE}=${token}; ${CSRF_COOKIE}=${csrf}` };
}
function write(who: Desk, url: string, body: object, method: 'POST' | 'PUT' = 'POST') {
  return app.app.inject({ method, url: `/api${url}`, payload: body, headers: { cookie: who.cookie, origin, 'x-csrf-token': who.csrf, 'idempotency-key': randomUUID() } });
}
async function read(who: Desk, id: string) {
  const response = await app.app.inject({ url: `/api/reservations/${id}`, headers: { cookie: who.cookie } });
  expect(response.statusCode, response.body).toBe(200);
  return ReservationResponseSchema.parse(response.json()).reservation;
}
async function catalog() {
  return app.runtime.db.transaction().execute(async db => {
    const building = randomUUID(), floor = randomUUID(), type = randomUUID();
    await db.insertInto('building').values({ id: building, name: `合成报到楼${building.slice(0, 8)}`, key_mode: 'NONE' }).execute();
    await db.insertInto('floor').values({ id: floor, building_id: building, name: '合成报到层' }).execute();
    await db.insertInto('room_type').values({ id: type, name: `合成报到四人房${type.slice(0, 8)}`, default_bed_count: 4, gender_policy: 'ANY' }).execute();
    const rooms = Array.from({ length: 80 }, (_, index) => ({ id: randomUUID(), building_id: building, floor_id: floor, room_type_id: type, number: `合成报到${String(index + 1).padStart(3, '0')}`, kind: 'GUEST' as const }));
    await db.insertInto('room').values(rooms).execute();
    await db.insertInto('bed').values(rooms.flatMap(room => Array.from({ length: 4 }, (_, n) => ({ id: randomUUID(), room_id: room.id, label: `合成床${n + 1}` })))).execute();
    return { type, rooms: new Set<string>(rooms.map(r => r.id)) };
  });
}
function fullPlan(current: Reservation, proposed: AllocationPlacement[]): AllocationPlacement[] {
  return [...current.stays.filter(s => s.status === 'RESERVED').map((stay): AllocationPlacement => ({
    clientId: stay.id, stayId: stay.id, mode: 'PERSON', roomId: stay.roomId, roomVersion: 1,
    during: stay.during, allocationMode: stay.allocationMode, memberIds: [...stay.memberIds],
  })), ...proposed];
}
function assignment(stay: Reservation['stays'][number]) {
  return { id: stay.id, roomId: stay.roomId, during: stay.during, allocationMode: stay.allocationMode, gender: stay.gender,
    memberIds: [...stay.memberIds].sort(), bedAssignments: [...stay.bedAssignments].sort((a, b) => a.memberId.localeCompare(b.memberId)), heldBedIds: [...stay.heldBedIds].sort() };
}
beforeAll(async () => {
  app = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: false,
    developmentKey: 'synthetic-team-arrival-session-key-32-bytes', outboxQueue: `hms.arrival.${randomUUID()}`,
    personalData: integrationPersonalDataConfig() });
  desks = await Promise.all(Array.from({ length: 5 }, () => desk()));
});
afterAll(async () => { await app?.close(); });

describe('TEAM-08 ALLOC-08 STAY-01 five-front-desk automatic arrival rehearsal', () => {
  it('TEAM-08 ALLOC-08 STAY-01: 300 people complete five concurrent 60-person batches with stale-version rereads, retained plans, separated genders and no missing or duplicate stays', async () => {
    const fixtureStart = performance.now(), rooms = await catalog(), fixtureMs = performance.now() - fixtureStart;
    const runName = randomUUID().slice(0, 8);
    const input: ReservationDraftInput = { source: 'TEAM', mode: 'PERSON', team: { name: `合成三百人报到${runName}`, categoryId: '70000000-0000-4000-8000-000000000001' }, during,
      contact: null, referrer: null, remarks: '仅为自动模拟耗时；不代表现场两小时吞吐。',
      members: Array.from({ length: 300 }, (_, index) => ({ id: randomUUID(), personId: null, name: `合成报到${runName}第${index + 1}位`, gender: index % 2 ? 'FEMALE' : 'MALE', phone: null, document: { action: 'CLEAR' } })) };
    const started = performance.now();
    const saved = await write(desks[0]!, `/reservation-drafts/${randomUUID()}`, { expectedVersion: 0, payload: input }, 'PUT');
    expect(saved.statusCode, saved.body).toBe(200); const draft = DraftResponseSchema.parse(saved.json()).draft;
    const created = await write(desks[0]!, '/reservations', { draftId: draft.id, draftVersion: draft.version });
    expect(created.statusCode, created.body).toBe(201); const reservation = ReservationResponseSchema.parse(created.json()).reservation;
    expect(reservation.members).toHaveLength(300); expect(new Set(desks.map(d => d.id)).size).toBe(5);

    const stats = desks.map((_desk, index) => ({ desk: index + 1, people: 60, recommendRequests: 0, previewRequests: 0, commitRequests: 0, checkInRequests: 0, staleResponses: 0, elapsedMs: 0 }));
    const committed = new Map<string, ReturnType<typeof assignment>>();
    let firstRecommendations = 0; let openGate: (() => void) | undefined;
    const recommendationGate = new Promise<void>(resolve => { openGate = resolve; });
    const recommendationStarted = performance.now();
    await Promise.all(desks.map(async (who, index) => {
      const batchStarted = performance.now(), stat = stats[index]!, selected = input.members.slice(index * 60, (index + 1) * 60).map(m => m.id), selectedSet = new Set(selected);
      const stale = (response: Awaited<ReturnType<typeof write>>) => {
        if (response.statusCode !== 409) return false;
        expect(response.json(), `desk ${index + 1}: ${response.body}`).toMatchObject({ code: 'STALE_VERSION' }); stat.staleResponses++; return true;
      };
      let allocated: Reservation | undefined;
      for (let attempt = 0; attempt < retryLimit; attempt++) {
        const current = await read(who, reservation.id);
        stat.recommendRequests++;
        const recommended = await write(who, `/reservations/${reservation.id}/team-allocation/recommend`, { expectedVersion: current.version, strategy: 'GROUP_SIZE', groupSize: 4, memberIds: selected,
          during, preferredRoomTypeId: rooms.type, preferredTags: [], splitByGender: true });
        if (stale(recommended)) continue;
        expect(recommended.statusCode, recommended.body).toBe(200);
        const suggestion = AllocationPreviewResponseSchema.parse(recommended.json()); expect(suggestion.allowed, JSON.stringify(suggestion.issues)).toBe(true);
        expect(suggestion.placements.flatMap(p => p.bedAssignments.map(a => a.memberId)).sort()).toEqual([...selected].sort());
        const proposed: AllocationPlacement[] = suggestion.placements.map(row => {
          expect(row.mode).toBe('PERSON'); expect(rooms.rooms.has(row.roomId)).toBe(true);
          if (row.mode !== 'PERSON') throw new Error('SYNTHETIC_EXPECTED_PERSON_PROPOSAL');
          return { clientId: row.clientId, mode: 'PERSON', roomId: row.roomId, roomVersion: row.roomVersion, during: row.during, allocationMode: row.allocationMode, memberIds: row.memberIds };
        });
        if (attempt === 0) { firstRecommendations++; if (firstRecommendations === desks.length) openGate!(); await recommendationGate; }
        const body = { expectedVersion: current.version, placements: fullPlan(current, proposed) };
        stat.previewRequests++;
        const preview = await write(who, `/reservations/${reservation.id}/allocation/preview`, body);
        if (stale(preview)) continue;
        expect(preview.statusCode, preview.body).toBe(200); expect(AllocationPreviewResponseSchema.parse(preview.json()).allowed).toBe(true);
        stat.commitRequests++;
        const response = await write(who, `/reservations/${reservation.id}/allocation/commit`, body);
        if (stale(response)) continue;
        expect(response.statusCode, response.body).toBe(200); allocated = ReservationResponseSchema.parse(response.json()).reservation;
        for (const old of current.stays) expect(allocated.stays.find(s => s.id === old.id)).toEqual(old);
        for (const stay of allocated.stays.filter(s => s.memberIds.some(id => selectedSet.has(id)))) {
          expect(stay.memberIds.every(id => selectedSet.has(id))).toBe(true); expect(committed.has(stay.id)).toBe(false); committed.set(stay.id, assignment(stay));
        }
        break;
      }
      expect(allocated, `desk ${index + 1} exceeded ${retryLimit} bounded allocation attempts`).toBeDefined();
      let checkedIn = false;
      for (let attempt = 0; attempt < retryLimit; attempt++) {
        const current = await read(who, reservation.id), ownStays = current.stays.filter(s => s.memberIds.some(id => selectedSet.has(id)));
        expect(ownStays.flatMap(s => s.memberIds).sort()).toEqual([...selected].sort());
        expect(ownStays.every(s => s.status === 'RESERVED')).toBe(true);
        stat.checkInRequests++;
        const response = await write(who, `/reservations/${reservation.id}/stays/check-in`, { expectedVersion: current.version, occurrence: { kind: 'NOW' }, selections: ownStays.map(s => ({ scope: 'ROOM', stayId: s.id, expectedStayVersion: s.version })) });
        if (stale(response)) continue;
        expect(response.statusCode, response.body).toBe(200);
        const arrived = ReservationResponseSchema.parse(response.json()).reservation;
        expect(arrived.stays.filter(s => ownStays.some(old => old.id === s.id)).every(s => s.status === 'IN_HOUSE')).toBe(true); checkedIn = true; break;
      }
      expect(checkedIn, `desk ${index + 1} exceeded ${retryLimit} bounded check-in attempts`).toBe(true);
      stat.elapsedMs = Number((performance.now() - batchStarted).toFixed(1));
    }));
    const workflowMs = performance.now() - recommendationStarted, arrivalMs = performance.now() - started;
    const final = await read(desks[0]!, reservation.id), db = app.runtime.db;
    const occupants = await db.selectFrom('room_stay_occupant').selectAll().where('reservation_id', '=', reservation.id).execute();
    const stays = await db.selectFrom('room_stay').selectAll().where('reservation_id', '=', reservation.id).execute();
    const personHolds = await db.selectFrom('person_hold as h').innerJoin('room_stay_occupant as o', 'o.id', 'h.occupant_id').selectAll('h').where('o.reservation_id', '=', reservation.id).execute();
    const bedHolds = await db.selectFrom('bed_hold as h').innerJoin('room_stay as s', 's.id', 'h.room_stay_id').selectAll('h').where('s.reservation_id', '=', reservation.id).execute();
    expect(final.members).toHaveLength(300); expect(final.unassignedMemberIds).toEqual([]);
    expect(new Set(final.members.map(m => m.personId)).size).toBe(300); expect(new Set(occupants.map(o => o.member_id)).size).toBe(300);
    expect(occupants).toHaveLength(300); expect(occupants.every(o => o.active && o.actual_check_in_at !== null && o.actual_check_out_at === null)).toBe(true);
    expect(personHolds).toHaveLength(300); expect(new Set(personHolds.map(h => h.person_id)).size).toBe(300); expect(personHolds.every(h => h.active)).toBe(true);
    expect(bedHolds).toHaveLength(300); expect(new Set(bedHolds.map(h => h.bed_id)).size).toBe(300); expect(bedHolds.every(h => h.active)).toBe(true);
    expect(stays).toHaveLength(committed.size); expect(stays.every(s => s.status === 'IN_HOUSE' && s.active)).toBe(true);
    expect(final.stays).toHaveLength(80); expect(final.stays.every(s => rooms.rooms.has(s.roomId))).toBe(true);
    for (const stay of final.stays) expect(assignment(stay)).toEqual(committed.get(stay.id));
    for (const roomId of new Set(stays.map(s => s.room_id))) {
      const inRoom = occupants.filter(o => o.room_id === roomId); expect(inRoom.length).toBeLessThanOrEqual(4);
      expect(new Set(inRoom.map(o => final.members.find(m => m.id === o.member_id)!.gender)).size).toBe(1);
    }
    expect(stats.every(s => s.commitRequests > 0 && s.checkInRequests > 0)).toBe(true); expect(stats.reduce((sum, s) => sum + s.staleResponses, 0)).toBeGreaterThanOrEqual(4);
    const actions = await db.selectFrom('audit_event').select(['actor_id', 'action']).where('entity_id', '=', reservation.id).where('action', 'in', ['reservation.allocated', 'reservation.stays.checked_in']).execute();
    for (const who of desks) expect(actions.filter(a => a.actor_id === who.id).map(a => a.action).sort()).toEqual(['reservation.allocated', 'reservation.stays.checked_in']);
    const metrics = { people: 300, independentDesks: 5, catalogRooms: 80, beds: 320, stays: stays.length, occupiedRooms: new Set(stays.map(s => s.room_id)).size, fixtureMs: Number(fixtureMs.toFixed(1)), workflowMs: Number(workflowMs.toFixed(1)), arrivalMs: Number(arrivalMs.toFixed(1)), stats, runtime: { node: process.version, platform: platform(), arch: arch() }, meaning: 'Machine HTTP/PG simulation only; not a claim about a two-hour on-site reception.' };
    await writeFile(join(tmpdir(), 'hms-m4-team-arrival-metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`);
    console.info(`TEAM-08 automatic synthetic arrival rehearsal ${JSON.stringify(metrics)}`);
  }, 120000);
});
