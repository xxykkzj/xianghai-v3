import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DraftResponseSchema, ReservationDraftInputSchema, ReservationResponseSchema, RoomResponseSchema,
  type DraftMemberInput, type Reservation, type ReservationDraftInput,
} from '@hms/contracts';
import { teamFixture, teamPayload } from './team-test-fixtures.js';

let f: Awaited<ReturnType<typeof teamFixture>>;
const day = (offset: number) => new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10);
const during = { from: day(-1), to: day(4) };
const occurrence = { kind: 'NOW' } as const;
const newMember = (name = '合成新增待分房成员'): DraftMemberInput => ({ id: randomUUID(), personId: null, name, gender: 'MALE', phone: null, document: { action: 'CLEAR' } });
function payload(count: number, mode: 'PERSON' | 'ROOM_BLOCK' = 'ROOM_BLOCK'): ReservationDraftInput {
  return { ...ReservationDraftInputSchema.parse(teamPayload(count, mode)), during };
}
async function order(id: string) {
  const response = await f.read(`/reservations/${id}`);
  expect(response.statusCode, response.body).toBe(200);
  return ReservationResponseSchema.parse(response.json()).reservation;
}
async function catalog(count = 1) {
  return f.app.runtime.db.transaction().execute(async db => {
    const building = randomUUID(), floor = randomUUID(), type = randomUUID();
    await db.insertInto('building').values({ id: building, name: syntheticLabel(building), key_mode: 'NONE' }).execute();
    await db.insertInto('floor').values({ id: floor, building_id: building, name: syntheticLabel(floor) }).execute();
    await db.insertInto('room_type').values({ id: type, name: syntheticLabel(type), default_bed_count: 4, gender_policy: 'ANY' }).execute();
    const rooms: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = randomUUID(); rooms.push(id);
      await db.insertInto('room').values({ id, building_id: building, floor_id: floor, room_type_id: type, number: `合成名单房${i + 1}`, kind: 'GUEST' }).execute();
      await db.insertInto('bed').values(Array.from({ length: 4 }, (_, n) => ({ id: randomUUID(), room_id: id, label: `合成床${n + 1}` }))).execute();
    }
    return { building, rooms };
  });
}
async function allocate(reservation: Reservation, rooms: readonly string[]) {
  const response = await f.write(`/reservations/${reservation.id}/allocation/commit`, {
    expectedVersion: reservation.version,
    placements: rooms.map(roomId => ({ clientId: randomUUID(), roomId, roomVersion: 1, during, allocationMode: 'EXCLUSIVE',
      ...(reservation.mode === 'ROOM_BLOCK' ? { mode: 'ROOM_BLOCK', gender: 'MALE' } : { mode: 'PERSON', memberIds: reservation.members.map(m => m.id) }) })),
  });
  expect(response.statusCode, response.body).toBe(200);
  return ReservationResponseSchema.parse(response.json()).reservation;
}
async function checkIn(reservation: Reservation) {
  const response = await f.write(`/reservations/${reservation.id}/stays/check-in`, {
    expectedVersion: reservation.version, occurrence,
    selections: reservation.stays.map(s => ({ scope: 'ROOM', stayId: s.id, expectedStayVersion: s.version })),
  });
  expect(response.statusCode, response.body).toBe(200);
  return ReservationResponseSchema.parse(response.json()).reservation;
}
async function edit(reservation: Reservation, mutate: (input: ReservationDraftInput) => void) {
  const opened = await f.write(`/reservations/${reservation.id}/draft`, { expectedVersion: reservation.version, draftId: randomUUID() });
  expect(opened.statusCode, opened.body).toBe(200);
  const draft = DraftResponseSchema.parse(opened.json()).draft;
  const input: ReservationDraftInput = { ...draft.payload, members: draft.payload.members.map(m => ({ ...m, document: { action: 'KEEP' } })) };
  mutate(input);
  const saved = await f.write(`/reservation-drafts/${draft.id}`, { expectedVersion: draft.version, payload: input }, f.front, 'PUT');
  expect(saved.statusCode, saved.body).toBe(200);
  const updated = DraftResponseSchema.parse(saved.json()).draft;
  return f.write(`/reservations/${reservation.id}/team-roster`, { expectedVersion: reservation.version, draftId: updated.id, draftVersion: updated.version }, f.front, 'PUT');
}
async function inventory(id: string) {
  const db = f.app.runtime.db;
  const stays = await db.selectFrom('room_stay').selectAll().where('reservation_id', '=', id).orderBy('id').execute();
  const stayIds = stays.map(s => s.id), roomIds = stays.map(s => s.room_id);
  const occupants = await db.selectFrom('room_stay_occupant').selectAll().where('reservation_id', '=', id).orderBy('id').execute();
  return {
    stays, occupants,
    rooms: roomIds.length ? await db.selectFrom('room').selectAll().where('id', 'in', roomIds).orderBy('id').execute() : [],
    beds: roomIds.length ? await db.selectFrom('bed').selectAll().where('room_id', 'in', roomIds).orderBy('id').execute() : [],
    holds: stayIds.length ? await db.selectFrom('bed_hold').selectAll().where('room_stay_id', 'in', stayIds).orderBy('id').execute() : [],
    cards: stayIds.length ? await db.selectFrom('key_card').selectAll().where('room_stay_id', 'in', stayIds).orderBy('id').execute() : [],
    personHolds: await db.selectFrom('person_hold as h').innerJoin('room_stay_occupant as o', 'o.id', 'h.occupant_id').selectAll('h').where('o.reservation_id', '=', id).orderBy('h.id').execute(),
    tasks: roomIds.length ? await db.selectFrom('task').selectAll().where('room_id', 'in', roomIds).orderBy('id').execute() : [],
    taskSources: stayIds.length ? await db.selectFrom('task_source').selectAll().where('room_stay_id', 'in', stayIds).orderBy('id').execute() : [],
  };
}
async function roster(id: string) {
  const members = await f.app.runtime.db.selectFrom('reservation_member').selectAll().where('reservation_id', '=', id).orderBy('id').execute();
  return { members, people: members.length ? await f.app.runtime.db.selectFrom('person').selectAll().where('id', 'in', members.map(m => m.person_id)).orderBy('id').execute() : [] };
}
beforeAll(async () => { f = await teamFixture(); });
afterAll(async () => { await f?.app.close(); });

describe('TEAM-01 TEAM-03 independent roster HTTP/PG conservation', () => {
  it('TEAM-03 TEAM-06: editing a complete 24-person ROOM_BLOCK roster preserves six in-house rooms, all holds and issued cards, and actual people remain unknown', async () => {
    let reservation = await f.create(payload(24));
    const rooms = await catalog(6);
    reservation = await checkIn(await allocate(reservation, rooms.rooms));
    await f.app.runtime.db.updateTable('building').set({ key_mode: 'MANUAL' }).where('id', '=', rooms.building).execute();
    const firstStay = reservation.stays[0]!;
    const card = await f.write(`/reservations/${reservation.id}/stays/${firstStay.id}/manual-cards`, {
      expectedVersion: reservation.version, expectedStayVersion: firstStay.version, occurrence,
      cards: [{ printedCardNumber: '930001', validFrom: `${during.from}T00:00:00Z`, validUntil: `${during.to}T00:00:00Z`, issueKind: 'NEW', confirmedPrepared: true, replacesCardId: null }],
    });
    expect(card.statusCode, card.body).toBe(200);
    reservation = ReservationResponseSchema.parse(card.json()).reservation;
    const before = await inventory(reservation.id), original = await roster(reservation.id);
    expect(before.stays).toHaveLength(6); expect(before.holds).toHaveLength(24); expect(before.cards).toHaveLength(1);
    expect(before.cards[0]!.state).toBe('ISSUED'); expect(before.personHolds).toEqual([]); expect(before.occupants).toEqual([]);
    const removedId = reservation.members[1]!.id, changedId = reservation.members[0]!.id, added = newMember();
    const response = await edit(reservation, input => {
      const changed = input.members.find(m => m.id === changedId)!; changed.name = '合成更正名单姓名'; changed.phone = '0000000001'; changed.gender = 'FEMALE';
      input.members = input.members.filter(m => m.id !== removedId); input.members.push(added);
    });
    expect(response.statusCode, response.body).toBe(200);
    const updated = ReservationResponseSchema.parse(response.json()).reservation;
    expect(updated.members).toHaveLength(24); expect(updated.members.find(m => m.id === changedId)).toMatchObject({ name: '合成更正名单姓名', phone: '0000000001', gender: 'FEMALE' });
    expect(updated.members.some(m => m.id === removedId)).toBe(false); expect(updated.members.some(m => m.id === added.id)).toBe(true);
    expect(await inventory(reservation.id)).toEqual(before);
    expect(await f.app.runtime.db.selectFrom('person').selectAll().where('id', 'in', original.people.map(p => p.id)).orderBy('id').execute()).toEqual(original.people);
    expect((await f.app.runtime.db.selectFrom('reservation_member').select('status').where('id', '=', removedId).executeTakeFirstOrThrow()).status).toBe('REMOVED');
    for (const roomId of rooms.rooms) {
      const result = await f.read(`/rooms/${roomId}`); expect(result.statusCode, result.body).toBe(200);
      const state = RoomResponseSchema.parse(result.json()).room.state;
      expect(state).toMatchObject({ baseState: 'IN_HOUSE', people: null, occupiedBeds: null, heldBeds: 4 }); expect(state.unknownReason).toBeTruthy();
    }
  });

  it.each(['RESERVED', 'IN_HOUSE', 'CHECKED_OUT', 'UNUSED'] as const)('TEAM-01 TEAM-03: PERSON %s history rejects removal or identity edits, but unchanged history plus a new unassigned member succeeds', async status => {
    const input = payload(1, 'PERSON'); input.members[0]!.document = { action: 'SET', type: 'PASSPORT', number: `T${randomUUID().replaceAll('-', '').slice(0, 15)}` };
    let reservation = await allocate(await f.create(input), (await catalog()).rooms);
    if (status === 'IN_HOUSE' || status === 'CHECKED_OUT') reservation = await checkIn(reservation);
    if (status === 'CHECKED_OUT' || status === 'UNUSED') {
      const stay = reservation.stays[0]!;
      const response = status === 'CHECKED_OUT'
        ? await f.write(`/reservations/${reservation.id}/stays/check-out`, { expectedVersion: reservation.version, occurrence, selections: [{ scope: 'ROOM', stayId: stay.id, expectedStayVersion: stay.version, capacityDisposition: 'RELEASE', returnCardIds: [] }] })
        : await f.write(`/reservations/${reservation.id}/stays/${stay.id}/unused`, { expectedVersion: reservation.version, expectedStayVersion: stay.version, reason: '合成未使用历史', occurrence });
      expect(response.statusCode, response.body).toBe(200); reservation = ReservationResponseSchema.parse(response.json()).reservation;
    }
    expect(reservation.stays[0]!.status).toBe(status);
    const before = await inventory(reservation.id), history = await roster(reservation.id), memberId = reservation.members[0]!.id;
    const attempts: [string, (input: ReservationDraftInput) => void][] = [
      ['remove', value => { value.members = []; }],
      ['name', value => { value.members[0]!.name = '合成不可改历史姓名'; }],
      ['gender', value => { value.members[0]!.gender = 'FEMALE'; }],
      ['phone', value => { value.members[0]!.phone = '0000000002'; }],
      ['document', value => { value.members[0]!.document = { action: 'CLEAR' }; }],
    ];
    for (const [kind, mutate] of attempts) {
      const response = await edit(reservation, mutate);
      expect(response.statusCode, `${status}/${kind}: ${response.body}`).toBe(409); expect(response.json()).toMatchObject({ code: 'RESERVATION_STATE_CONFLICT' });
      expect(await inventory(reservation.id)).toEqual(before); expect(await roster(reservation.id)).toEqual(history); expect((await order(reservation.id)).version).toBe(reservation.version);
    }
    const added = newMember(); const allowed = await edit(reservation, value => { value.members.push(added); });
    expect(allowed.statusCode, allowed.body).toBe(200);
    const updated = ReservationResponseSchema.parse(allowed.json()).reservation;
    expect(updated.members).toHaveLength(2); expect(updated.unassignedMemberIds).toContain(added.id);
    expect(await inventory(reservation.id)).toEqual(before);
    expect(await f.app.runtime.db.selectFrom('reservation_member').selectAll().where('id', '=', memberId).executeTakeFirstOrThrow()).toEqual(history.members[0]);
    expect(await f.app.runtime.db.selectFrom('person').selectAll().where('id', '=', history.people[0]!.id).executeTakeFirstOrThrow()).toEqual(history.people[0]);
    expect(updated.members.find(m => m.id === memberId)).toEqual(reservation.members[0]);
  });

  it('TEAM-03 C2 INV-C: one reliable identity can remain on two teams and an allocated personal order with warnings only and zero ROOM_BLOCK person holds', async () => {
    const document = { action: 'SET', type: 'PASSPORT', number: `C${randomUUID().replaceAll('-', '').slice(0, 15)}` } as const;
    const personalPayload = payload(1, 'PERSON'); personalPayload.source = 'FRONT_DESK'; personalPayload.members[0]!.document = document;
    const personal = await allocate(await f.create(personalPayload), (await catalog()).rooms);
    const personalBefore = await inventory(personal.id); expect(personalBefore.personHolds).toHaveLength(1); expect(personalBefore.personHolds[0]!.active).toBe(true);
    const teamPayloadA = payload(1); teamPayloadA.members[0]!.document = document;
    const first = await f.create(teamPayloadA);
    const teamPayloadB = payload(1); teamPayloadB.members[0]!.document = document;
    const second = await f.create(teamPayloadB);
    expect(first.members[0]!.personId).toBe(personal.members[0]!.personId); expect(second.members[0]!.personId).toBe(personal.members[0]!.personId);
    expect(new Set([first.members[0]!.id, second.members[0]!.id, personal.members[0]!.id]).size).toBe(3);
    for (const team of [await order(first.id), await order(second.id)]) {
      expect(team.warnings.filter(w => w.kind === 'ROSTER_OVERLAP').map(w => w.reservationId).sort()).toEqual([personal.id, team.id === first.id ? second.id : first.id].sort());
      expect((await inventory(team.id)).occupants).toEqual([]); expect((await inventory(team.id)).personHolds).toEqual([]);
    }
    expect((await order(personal.id)).warnings.filter(w => w.kind === 'ROSTER_OVERLAP')).toHaveLength(2);
    const refreshed = await order(second.id), warningIds = refreshed.warnings.filter(w => w.kind === 'ROSTER_OVERLAP').map(w => w.id);
    const acknowledged = await f.write(`/reservations/${second.id}/acknowledge-warnings`, { expectedVersion: refreshed.version, warningIds });
    expect(acknowledged.statusCode, acknowledged.body).toBe(200);
    expect(ReservationResponseSchema.parse(acknowledged.json()).reservation.warnings.filter(w => warningIds.includes(w.id)).every(w => w.acknowledged)).toBe(true);
    expect(await f.app.runtime.db.selectFrom('reservation_event').select('id').where('reservation_id', '=', second.id).where('type', '=', 'WARNINGS_ACKNOWLEDGED').execute()).toHaveLength(1);
    expect(await inventory(personal.id)).toEqual(personalBefore); expect((await inventory(second.id)).personHolds).toEqual([]);
  });

  it.each(['ROOM_BLOCK', 'PERSON'] as const)('TEAM-03 INV-H: borrowed member UUID in %s roster rejects the whole update without overwriting the other order or leaving a person behind', async mode => {
    const source = await f.create(payload(1)), target = await f.create(payload(1, mode));
    const sourceBefore = await roster(source.id), targetBefore = await roster(target.id), targetInventory = await inventory(target.id);
    const peopleBefore = await f.app.runtime.db.selectFrom('person').select('id').orderBy('id').execute();
    const identityBefore = await f.app.runtime.db.selectFrom('person_identity').selectAll().orderBy('person_id').execute();
    const response = await edit(target, input => {
      input.members.push({ ...newMember('合成应回滚的新客档'), document: { action: 'SET', type: 'PASSPORT', number: `R${randomUUID().replaceAll('-', '').slice(0, 15)}` } });
      input.members.push({ ...newMember('合成借用他单编号'), id: source.members[0]!.id });
    });
    expect(response.statusCode, response.body).toBe(409); expect(response.json()).toMatchObject({ code: 'RESERVATION_STATE_CONFLICT' });
    expect(await roster(source.id)).toEqual(sourceBefore); expect(await roster(target.id)).toEqual(targetBefore); expect(await inventory(target.id)).toEqual(targetInventory);
    expect(await f.app.runtime.db.selectFrom('person').select('id').orderBy('id').execute()).toEqual(peopleBefore);
    expect(await f.app.runtime.db.selectFrom('person_identity').selectAll().orderBy('person_id').execute()).toEqual(identityBefore);
    expect((await order(target.id)).version).toBe(target.version); expect((await order(source.id)).version).toBe(source.version);
  });
});
