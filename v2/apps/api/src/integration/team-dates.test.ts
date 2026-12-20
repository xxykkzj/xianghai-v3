import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DraftResponseSchema, ReservationDraftInputSchema, ReservationResponseSchema, type Reservation, type ReservationDraftInput } from '@hms/contracts';
import { teamFixture, teamPayload } from './team-test-fixtures.js';

let f: Awaited<ReturnType<typeof teamFixture>>;
const day = (offset: number) => new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10);
const originalDuring = { from: day(-1), to: day(4) }, changedDuring = { from: day(1), to: day(3) };
const occurrence = { kind: 'NOW' } as const;
type Mode = 'PERSON' | 'ROOM_BLOCK';
const paths = [false, true].flatMap(generic => (['PERSON', 'ROOM_BLOCK'] as const).map(mode => ({ generic, mode })));
function result(response: { statusCode: number; body: string; json(): unknown }) {
  expect(response.statusCode, response.body).toBe(200);
  return ReservationResponseSchema.parse(response.json()).reservation;
}
async function current(id: string) { return result(await f.read(`/reservations/${id}`)); }
async function create(mode: Mode, allocate = true, source: 'TEAM' | 'FRONT_DESK' = 'TEAM') {
  const payload = ReservationDraftInputSchema.parse({ ...teamPayload(1, mode), source, during: originalDuring });
  let reservation = await f.create(payload);
  if (!allocate) return { reservation, buildingId: null };
  const buildingId = randomUUID(), floorId = randomUUID(), typeId = randomUUID(), roomId = randomUUID();
  await f.app.runtime.db.transaction().execute(async db => {
  await db.insertInto('building').values({ id: buildingId, name: syntheticLabel(buildingId), key_mode: 'NONE' }).execute();
  await db.insertInto('floor').values({ id: floorId, building_id: buildingId, name: syntheticLabel(floorId) }).execute();
  await db.insertInto('room_type').values({ id: typeId, name: syntheticLabel(typeId), default_bed_count: 1, gender_policy: 'ANY' }).execute();
  await db.insertInto('room').values({ id: roomId, building_id: buildingId, floor_id: floorId, room_type_id: typeId, number: '合成改期房', kind: 'GUEST' }).execute();
  await db.insertInto('bed').values({ id: randomUUID(), room_id: roomId, label: '合成床' }).execute();
  });
  reservation = result(await f.write(`/reservations/${reservation.id}/allocation/commit`, { expectedVersion: reservation.version, placements: [{ clientId: randomUUID(), roomId, roomVersion: 1, during: originalDuring, allocationMode: 'EXCLUSIVE', ...(mode === 'PERSON' ? { mode, memberIds: reservation.members.map(m => m.id) } : { mode, gender: 'MALE' }) }] }));
  return { reservation, buildingId };
}
async function prepareEdit(reservation: Reservation, generic: boolean, mutate: (payload: ReservationDraftInput) => void) {
  const opened = await f.write(`/reservations/${reservation.id}/draft`, { expectedVersion: reservation.version, draftId: randomUUID() });
  expect(opened.statusCode, opened.body).toBe(200);
  const draft = DraftResponseSchema.parse(opened.json()).draft;
  const payload: ReservationDraftInput = { ...draft.payload, members: draft.payload.members.map(m => ({ ...m, document: { action: 'KEEP' } })) };
  mutate(payload);
  const saved = await f.write(`/reservation-drafts/${draft.id}`, { expectedVersion: draft.version, payload }, f.front, 'PUT');
  expect(saved.statusCode, saved.body).toBe(200);
  const next = DraftResponseSchema.parse(saved.json()).draft;
  return { url: `/reservations/${reservation.id}${generic ? '' : '/team-roster'}`, input: { expectedVersion: reservation.version, draftId: next.id, draftVersion: next.version } };
}
async function edit(reservation: Reservation, generic: boolean, mutate: (payload: ReservationDraftInput) => void) {
  const prepared = await prepareEdit(reservation, generic, mutate);
  return f.write(prepared.url, prepared.input, f.front, 'PUT');
}
async function facts(id: string) {
  const db = f.app.runtime.db;
  return {
    reservation: await db.selectFrom('reservation').selectAll().where('id', '=', id).execute(),
    members: await db.selectFrom('reservation_member').selectAll().where('reservation_id', '=', id).orderBy('id').execute(),
    stays: await db.selectFrom('room_stay').selectAll().where('reservation_id', '=', id).orderBy('id').execute(),
    occupants: await db.selectFrom('room_stay_occupant').selectAll().where('reservation_id', '=', id).orderBy('id').execute(),
    holds: await db.selectFrom('bed_hold as h').innerJoin('room_stay as s', 's.id', 'h.room_stay_id').selectAll('h').where('s.reservation_id', '=', id).orderBy('h.id').execute(),
    events: await db.selectFrom('reservation_event').selectAll().where('reservation_id', '=', id).orderBy('id').execute(),
  };
}
beforeAll(async () => { f = await teamFixture(); });
afterAll(async () => { await f?.app.close(); });

describe('RES-03 TEAM-01 TEAM-03 M4-R1: whole-order date changes share one rule on both HTTP paths', () => {
  it.each(paths)('$mode generic=$generic: pre-arrival dates change with or without allocation; old facts release, member dates follow, audit and event persist', async ({ mode, generic }) => {
    for (const allocated of [false, true]) {
      const { reservation } = await create(mode, allocated), old = await facts(reservation.id);
      const next = result(await edit(reservation, generic, payload => { payload.during = changedDuring; }));
      expect(next.during).toEqual(changedDuring); expect(next.members.map(m => m.id)).toEqual(reservation.members.map(m => m.id));
      expect(next.stays.map(s => [s.id, s.status])).toEqual(reservation.stays.map(s => [s.id, 'REPLACED']));
      const after = await facts(reservation.id);
      expect(after.members.every(m => m.during === `[${changedDuring.from},${changedDuring.to})`)).toBe(true);
      expect(after.members.map(m => [m.id, m.person_id, m.name_snapshot, m.gender_snapshot, m.phone_snapshot, m.document_masked_snapshot])).toEqual(old.members.map(m => [m.id, m.person_id, m.name_snapshot, m.gender_snapshot, m.phone_snapshot, m.document_masked_snapshot]));
      expect(after.holds.every(h => !h.active)).toBe(true); expect(after.occupants.every(o => !o.active)).toBe(true);
      const event = after.events.find(e => e.type === 'UPDATED');
      expect(event?.details).toMatchObject({ dateChanged: true, replacedStayIds: reservation.stays.map(s => s.id) });
      const audit = await f.app.runtime.db.selectFrom('audit_event').selectAll().where('entity_id', '=', reservation.id).execute();
      expect(audit.some(a => JSON.stringify(a.before_after).includes('"dateChanged":true'))).toBe(true);
    }
  });

  it.each(paths)('$mode generic=$generic: ISSUED and LOST cards block dates atomically, returning the card enables the change', async ({ mode, generic }) => {
    const fixture = await create(mode), buildingId = fixture.buildingId;
    let reservation = fixture.reservation;
    await f.app.runtime.db.updateTable('building').set({ key_mode: 'MANUAL' }).where('id', '=', buildingId!).execute();
    const stay = reservation.stays[0]!;
    reservation = result(await f.write(`/reservations/${reservation.id}/stays/${stay.id}/manual-cards`, { expectedVersion: reservation.version, expectedStayVersion: stay.version, occurrence, cards: [{ printedCardNumber: '930004', validFrom: `${originalDuring.from}T00:00:00Z`, validUntil: `${originalDuring.to}T00:00:00Z`, issueKind: 'NEW', confirmedPrepared: true, replacesCardId: null }] }));
    for (const state of ['ISSUED', 'LOST']) {
      if (state === 'LOST') {
        const card = await f.app.runtime.db.selectFrom('key_card').selectAll().where('room_stay_id', '=', stay.id).executeTakeFirstOrThrow();
        const lost = await f.write(`/key-cards/${card.id}/record-lost`, { expectedVersion: card.version, occurrence, reason: '合成改期前报失' }); expect(lost.statusCode, lost.body).toBe(200);
        reservation = await current(reservation.id);
      }
      const before = await facts(reservation.id), cards = await f.app.runtime.db.selectFrom('key_card').selectAll().where('room_stay_id', '=', stay.id).execute();
      const response = await edit(reservation, generic, payload => { payload.during = changedDuring; });
      expect(response.statusCode, response.body).toBe(409); expect(response.json()).toMatchObject({ code: 'CARD_RETURN_REQUIRED' });
      expect(await facts(reservation.id)).toEqual(before); expect(await f.app.runtime.db.selectFrom('key_card').selectAll().where('room_stay_id', '=', stay.id).execute()).toEqual(cards);
    }
    const card = await f.app.runtime.db.selectFrom('key_card').selectAll().where('room_stay_id', '=', stay.id).executeTakeFirstOrThrow();
    const returned = await f.write(`/key-cards/${card.id}/record-return`, { expectedVersion: card.version, occurrence, confirmedReturned: true }); expect(returned.statusCode, returned.body).toBe(200);
    reservation = await current(reservation.id);
    expect(result(await edit(reservation, generic, payload => { payload.during = changedDuring; })).during).toEqual(changedDuring);
  });

  it.each(paths)('$mode generic=$generic: any actual arrival freezes dates, including ended UNUSED history; roster-only change still works', async ({ mode, generic }) => {
    let { reservation } = await create(mode);
    const stay = reservation.stays[0]!;
    reservation = result(await f.write(`/reservations/${reservation.id}/stays/check-in`, { expectedVersion: reservation.version, occurrence, selections: [{ scope: 'ROOM', stayId: stay.id, expectedStayVersion: stay.version }] }));
    for (const stage of ['IN_HOUSE', 'UNUSED']) {
      if (stage === 'UNUSED') reservation = result(await f.write(`/reservations/${reservation.id}/stays/${stay.id}/unused`, { expectedVersion: reservation.version, expectedStayVersion: reservation.stays[0]!.version, occurrence, reason: '合成撤销误入住保留历史' }));
      expect(reservation.stays[0]!.status).toBe(stage); expect(reservation.stays[0]!.actualCheckInAt).not.toBeNull();
      const before = await facts(reservation.id);
      const denied = await edit(reservation, generic, payload => { payload.during = changedDuring; });
      expect(denied.statusCode, denied.body).toBe(409); expect(denied.json()).toMatchObject({ code: 'RESERVATION_STATE_CONFLICT' }); expect(await facts(reservation.id)).toEqual(before);
      reservation = result(await edit(reservation, generic, payload => { payload.remarks = `合成历史保留${stage}`; }));
      expect(reservation.during).toEqual(originalDuring);
    }
  });

  it.each([false, true])('PERSON generic=%s: retained RESERVED capacity with actual history also freezes dates', async generic => {
    let { reservation } = await create('PERSON'); const stay = reservation.stays[0]!;
    reservation = result(await f.write(`/reservations/${reservation.id}/stays/check-in`, { expectedVersion: reservation.version, occurrence, selections: [{ scope: 'ROOM', stayId: stay.id, expectedStayVersion: stay.version }] }));
    reservation = result(await f.write(`/reservations/${reservation.id}/stays/check-out`, { expectedVersion: reservation.version, occurrence, selections: [{ scope: 'PEOPLE', stayId: stay.id, expectedStayVersion: reservation.stays[0]!.version, occupantIds: (reservation.stays[0]!.occupants ?? []).map(o => o.id), capacityDisposition: 'KEEP', returnCardIds: [] }] }));
    expect(reservation.stays[0]!.status).toBe('RESERVED'); expect(reservation.stays[0]!.actualCheckInAt).not.toBeNull();
    const before = await facts(reservation.id), denied = await edit(reservation, generic, payload => { payload.during = changedDuring; });
    expect(denied.statusCode, denied.body).toBe(409); expect(denied.json()).toMatchObject({ code: 'RESERVATION_STATE_CONFLICT' }); expect(await facts(reservation.id)).toEqual(before);
  });

  it.each(paths)('$mode generic=$generic: repeated date changes preserve old replaced history and replay cannot release or audit twice', async ({ mode, generic }) => {
    let { reservation } = await create(mode);
    reservation = result(await edit(reservation, generic, payload => { payload.during = changedDuring; }));
    const oldHistory = await facts(reservation.id);
    const prepared = await prepareEdit(reservation, generic, payload => { payload.during = originalDuring; }), key = randomUUID();
    const response = await f.write(prepared.url, prepared.input, f.front, 'PUT', key); result(response);
    const beforeReplay = await facts(reservation.id);
    const replay = await f.write(prepared.url, prepared.input, f.front, 'PUT', key);
    expect(replay.statusCode, replay.body).toBe(200); expect(replay.json()).toEqual(response.json()); expect(await facts(reservation.id)).toEqual(beforeReplay);
    const stale = await f.write(`/reservations/${reservation.id}${generic ? '/team-roster' : ''}`, prepared.input, f.front, 'PUT');
    expect(stale.statusCode, stale.body).toBe(409); expect(stale.json()).toMatchObject({ code: 'STALE_VERSION' });
    const after = await facts(reservation.id); expect(after.stays).toEqual(oldHistory.stays); expect(after.occupants).toEqual(oldHistory.occupants); expect(after.holds).toEqual(oldHistory.holds);
    expect(after.members.every(m => m.during === `[${originalDuring.from},${originalDuring.to})`)).toBe(true);
    expect(after.events.filter(e => e.type === 'UPDATED')).toHaveLength(2);
  });

  it.each(paths)('$mode generic=$generic: a competing arrival and whole-order date change have one winner and one stale result', async ({ mode, generic }) => {
    const { reservation } = await create(mode), stay = reservation.stays[0]!;
    const prepared = await prepareEdit(reservation, generic, payload => { payload.during = changedDuring; });
    const responses = await Promise.all([
      f.write(prepared.url, prepared.input, f.front, 'PUT'),
      f.write(`/reservations/${reservation.id}/stays/check-in`, { expectedVersion: reservation.version, occurrence, selections: [{ scope: 'ROOM', stayId: stay.id, expectedStayVersion: stay.version }] }, f.admin),
    ]);
    expect(responses.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect(responses.find(r => r.statusCode === 409)!.json()).toMatchObject({ code: 'STALE_VERSION' });
    const after = await current(reservation.id); expect(after.stays).toHaveLength(1); expect(after.stays[0]!.id).toBe(stay.id);
    if (responses[0]!.statusCode === 200) { expect(after.during).toEqual(changedDuring); expect(after.stays[0]!).toMatchObject({ status: 'REPLACED', actualCheckInAt: null }); }
    else { expect(after.during).toEqual(originalDuring); expect(after.stays[0]!.status).toBe('IN_HOUSE'); expect(after.stays[0]!.actualCheckInAt).not.toBeNull(); }
  });

  it('RES-03 M4-S2: FRONT_DESK ROOM_BLOCK roster membership changes leave the assigned rooms and holds unchanged', async () => {
    const { reservation } = await create('ROOM_BLOCK', true, 'FRONT_DESK'), before = await facts(reservation.id);
    result(await edit(reservation, true, payload => { payload.members = []; }));
    const after = await facts(reservation.id); expect(after.stays).toEqual(before.stays); expect(after.holds).toEqual(before.holds);
  });
});
