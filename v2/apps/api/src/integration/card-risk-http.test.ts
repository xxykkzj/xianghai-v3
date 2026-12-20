import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { sql } from 'kysely';
import { createDesk, pairDevice } from '../device-control.js';
import { digest } from '../security.js';
import { businessDateAt } from '@hms/domain';
import { ReservationResponseSchema, TeamRoomAddResponseSchema } from '@hms/contracts';
import { createDevelopmentApplication } from '../dev-application.js';
import { fixture, handle } from './stay-test-fixtures.js';

const origin = 'http://127.0.0.1:5173', actor = '00000000-0000-4000-8000-000000000002';
const day = (offset: number) => businessDateAt(new Date(Date.now() + offset * 86400000));
const during = { from: day(-1), to: day(3) }, range = `[${during.from},${during.to})`;
let app: Awaited<ReturnType<typeof createDevelopmentApplication>>, cookie: string, csrf: string;
const write = (url: string, payload: object, key = randomUUID(), method: 'POST' | 'PUT' = 'POST') => app.app.inject({ method, url: `/api${url}`, payload, headers: { origin, cookie, 'x-csrf-token': csrf, 'idempotency-key': key } });
type Risk = { snapshot: string; rooms: { roomId: string; cards: { id: string }[]; unboundCards: { commandId: string; ordinal: number }[]; commands: { id: string }[]; occupied: boolean; remedy: string }[] };
async function oldCard(roomId: string, options: { from?: string; until?: string; state?: 'ISSUED' | 'LOST' | 'RETURNED' | 'REVOKED' } = {}) {
  const id = randomUUID(), reservationId = randomUUID(), stayId = randomUUID();
  await handle.db.transaction().execute(async db => {
    await db.insertInto('reservation').values({ id: reservationId, reference: reservationId, source: 'FRONT_DESK', mode: 'ROOM_BLOCK', during: `[${day(-4)},${day(-2)})` }).execute();
    await db.insertInto('room_stay').values({ id: stayId, reservation_id: reservationId, room_id: roomId, during: `[${day(-4)},${day(-2)})`, exclusive: true, gender_key: 'MALE', status: 'CHECKED_OUT', actual_check_in_at: new Date(Date.now() - 4 * 86400000), actual_check_out_at: new Date(Date.now() - 2 * 86400000) }).execute();
    await db.insertInto('key_card').values({ id, room_stay_id: stayId, room_id: roomId, source: 'MANUAL', issue_kind: 'NEW', serial: '合成历史卡', state: options.state ?? 'LOST', return_required_at: new Date(), return_reason: 'CHECKOUT', valid: `[${options.from ?? `${day(-4)}T00:00:00+08:00`},${options.until ?? `${day(2)}T12:00:00+08:00`})` }).execute();
  });
  return id;
}
async function freeRoom() {
  const f = await fixture(true, 'ROOM_BLOCK', 'NONE', range);
  await handle.db.transaction().execute(async db => { await db.updateTable('bed_hold').set({ active: false }).where('room_stay_id', '=', f.stay).execute(); await db.updateTable('room_stay').set({ status: 'UNUSED', release_kind: 'UNUSED' }).where('id', '=', f.stay).execute(); });
  return f;
}
async function deviceCommand(roomId: string, state: 'CLAIMED' | 'UNKNOWN' | 'SUCCEEDED' | 'FAILED', kind: 'CHECKOUT' | 'ISSUE' = 'CHECKOUT') {
  const db = handle.db, adminId = '00000000-0000-4000-8000-000000000001';
  const room = await db.selectFrom('room').select('building_id').where('id', '=', roomId).executeTakeFirstOrThrow();
  const desk = await db.transaction().execute(tx => createDesk(tx, adminId, { name: '合成风险桌位', buildingIds: [room.building_id], staffIds: [] }));
  const deskId = desk.entityId, pairingCode = randomBytes(32).toString('base64url'), pairingId = randomUUID();
  await db.insertInto('device_pairing').values({ id: pairingId, desk_id: deskId, code_digest: digest(`device-pairing:v1:${pairingCode}`), created_by: adminId, created_at: sql<Date>`statement_timestamp()`, expires_at: sql<Date>`statement_timestamp() + interval '10 minutes'` }).execute();
  const paired = await db.transaction().execute(tx => pairDevice(tx, { pairingCode, clientSecret: randomBytes(32).toString('base64url'), programVersion: '0.8.0' }, randomUUID()));
  const id = randomUUID(), stay = await db.selectFrom('room_stay').select('id').where('room_id', '=', roomId).orderBy('id').executeTakeFirstOrThrow();
  await db.insertInto('device_command').values({ id, desk_id: deskId, target_device_id: paired.device.id, actor_id: actor, room_id: roomId, room_stay_id: kind === 'ISSUE' ? stay.id : null, key_card_id: null, kind, state,
    payload: { kind, validFrom: `${day(-1)}T00:00:00+08:00`, validUntil: `${day(3)}T12:00:00+08:00` }, context: {}, claimed_at: sql<Date>`statement_timestamp()`, unknown_after: sql<Date>`statement_timestamp() + interval '360 seconds'`, finished_at: state === 'CLAIMED' ? null : sql<Date>`statement_timestamp()` }).execute();
  return id;
}
const place = (roomId: string, members?: string[]) => ({ clientId: randomUUID(), roomId, roomVersion: 1, during, allocationMode: 'EXCLUSIVE', ...(members ? { mode: 'PERSON', memberIds: members } : { mode: 'ROOM_BLOCK', gender: 'MALE' }) });
async function scenario(kind: 'ALLOCATE' | 'TEAM_ADD' | 'CHECK_IN' | 'MOVE' | 'WALK_IN') {
  const f = await fixture(true, kind === 'TEAM_ADD' ? 'ROOM_BLOCK' : 'PERSON', 'NONE', range);
  if (kind === 'ALLOCATE') return { roomId: f.room, id: f.id, url: `/reservations/${f.id}/allocation/commit`, input: { expectedVersion: 1, placements: [place(f.room, f.occupants.map(o => o.member))] }, status: 200 };
  if (kind === 'CHECK_IN') return { roomId: f.room, id: f.id, url: `/reservations/${f.id}/stays/check-in`, input: { expectedVersion: 1, selections: [{ scope: 'ROOM', stayId: f.stay, expectedStayVersion: 1 }], occurrence: { kind: 'NOW' } }, status: 200 };
  const target = await freeRoom();
  if (kind === 'TEAM_ADD') { await handle.db.updateTable('reservation').set({ source: 'TEAM' }).where('id', '=', f.id).execute(); return { roomId: target.room, id: f.id, url: `/reservations/${f.id}/team-rooms/add`, input: { expectedVersion: 1, placements: [place(target.room)] }, status: 200 }; }
  if (kind === 'MOVE') {
    const arrival = await write(`/reservations/${f.id}/stays/check-in`, { expectedVersion: 1, selections: [{ scope: 'ROOM', stayId: f.stay, expectedStayVersion: 1 }], occurrence: { kind: 'NOW' } }); expect(arrival.statusCode, arrival.body).toBe(200);
    const r = ReservationResponseSchema.parse(arrival.json()).reservation;
    return { roomId: target.room, id: f.id, url: `/reservations/${f.id}/stays/${f.stay}/move`, input: { expectedVersion: r.version, expectedStayVersion: r.stays.find(s => s.id === f.stay)!.version, targetStayId: randomUUID(), targetRoomId: target.room, targetRoomVersion: 1, allocationMode: 'EXCLUSIVE', reason: '合成旧卡风险换房', occurrence: { kind: 'NOW' }, targetManualCards: [], scope: 'ROOM' }, status: 200 };
  }
  const draftId = randomUUID(), memberId = randomUUID();
  const saved = await write(`/reservation-drafts/${draftId}`, { expectedVersion: 0, payload: { source: 'WALK_IN', mode: 'PERSON', during, contact: null, referrer: null, remarks: '合成旧卡风险临时到访', members: [{ id: memberId, personId: null, name: '合成到访客', gender: 'MALE', phone: null, document: { action: 'CLEAR' } }] } }, randomUUID(), 'PUT'); expect(saved.statusCode, saved.body).toBe(200);
  return { roomId: target.room, id: null, url: '/walk-ins', input: { draftId, draftVersion: 1, placements: [place(target.room, [memberId])] }, status: 201 };
}
function risk(response: Awaited<ReturnType<typeof write>>, code = 'CARD_RISK_CONFIRMATION_REQUIRED'): Risk { expect(response.statusCode, response.body).toBe(409); expect(response.json()).toMatchObject({ code }); return response.json<{ details: { cardRisk: Risk } }>().details.cardRisk; }
beforeAll(async () => {
  app = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: false, developmentKey: 'synthetic-m8-card-risk-http-session', outboxQueue: `hms.card-risk.${randomUUID()}`, personalData: integrationPersonalDataConfig() });
  const login = await app.app.inject({ method: 'POST', url: '/api/dev/login', headers: { origin, 'idempotency-key': randomUUID() }, payload: { staffId: actor } }); expect(login.statusCode).toBe(201); cookie = login.cookies.map(c => `${c.name}=${c.value}`).join('; '); csrf = login.json<{ csrfToken: string }>().csrfToken;
});
afterAll(async () => app?.close());
describe('KEY-09 ALLOC-08 STAY-01 STAY-03 TEAM-04: card risk across five actual HTTP entry points', () => {
  it.each(['ALLOCATE', 'TEAM_ADD', 'CHECK_IN', 'MOVE', 'WALK_IN'] as const)('%s requires current explicit confirmation, then commits one audited receipt without discarding old cards', async kind => {
    const s = await scenario(kind), cardId = await oldCard(s.roomId), before = await handle.db.selectFrom('key_card').selectAll().where('id', '=', cardId).executeTakeFirstOrThrow();
    const warning = risk(await write(s.url, s.input)); expect(warning.snapshot).toMatch(/^[0-9a-f]{64}$/); expect(warning.rooms).toEqual(expect.arrayContaining([expect.objectContaining({ roomId: s.roomId, cards: expect.arrayContaining([expect.objectContaining({ id: cardId })]), occupied: false })]));
    const input = { ...s.input, cardRiskConfirmation: { snapshot: warning.snapshot, confirmed: true } }, key = randomUUID();
    const result = await write(s.url, input, key); expect(result.statusCode, result.body).toBe(s.status); const saved = (kind === 'TEAM_ADD' ? TeamRoomAddResponseSchema : ReservationResponseSchema).parse(result.json()).reservation;
    expect((await write(s.url, input, key)).json()).toEqual(result.json());
    expect(await handle.db.selectFrom('key_card').selectAll().where('id', '=', cardId).executeTakeFirstOrThrow()).toEqual(before);
    const audit = await handle.db.selectFrom('audit_event').select('before_after').where('entity_id', '=', saved.id).where('action', 'not like', '%.preview').execute();
    expect(audit.filter(a => JSON.stringify(a.before_after).includes(warning.snapshot)), JSON.stringify({ snapshot: warning.snapshot, audit })).toHaveLength(1);
  });
  it('a new or changed card invalidates a prior snapshot; an unchanged allocation preserves stay and card identities without confirming unrelated risk', async () => {
    const s = await scenario('ALLOCATE'); await oldCard(s.roomId);
    const first = risk(await write(s.url, s.input)); const added = await oldCard(s.roomId);
    const second = risk(await write(s.url, { ...s.input, cardRiskConfirmation: { snapshot: first.snapshot, confirmed: true } }), 'CARD_RISK_CONFIRMATION_STALE'); expect(second.snapshot).not.toBe(first.snapshot);
    await handle.db.updateTable('key_card').set({ state: 'RETURNED', version: sql<number>`version+1` }).where('id', '=', added).execute();
    const third = risk(await write(s.url, { ...s.input, cardRiskConfirmation: { snapshot: second.snapshot, confirmed: true } }), 'CARD_RISK_CONFIRMATION_STALE'); expect(third.snapshot).not.toBe(second.snapshot);
    const result = await write(s.url, { ...s.input, cardRiskConfirmation: { snapshot: third.snapshot, confirmed: true } }); expect(result.statusCode, result.body).toBe(200);
    const r = ReservationResponseSchema.parse(result.json()).reservation, live = r.stays.find(stay => stay.status === 'RESERVED')!;
    const before = await handle.db.selectFrom('room_stay').selectAll().where('id', '=', live.id).executeTakeFirstOrThrow();
    const same = await write(s.url, { expectedVersion: r.version, placements: [{ ...place(s.roomId, live.memberIds), stayId: live.id }] }); expect(same.statusCode, same.body).toBe(200);
    expect(await handle.db.selectFrom('room_stay').selectAll().where('id', '=', live.id).executeTakeFirstOrThrow()).toEqual(before);
  });
  it('expired, returned, revoked and non-overlapping cards do not require confirmation', async () => {
    const s = await scenario('CHECK_IN');
    await oldCard(s.roomId, { until: `${day(-1)}T12:00:00+08:00` });
    await oldCard(s.roomId, { state: 'RETURNED' }); await oldCard(s.roomId, { state: 'REVOKED' });
    await oldCard(s.roomId, { from: `${day(5)}T00:00:00+08:00`, until: `${day(6)}T12:00:00+08:00` });
    const result = await write(s.url, s.input); expect(result.statusCode, result.body).toBe(200);
  });
  it('only the exact target stay’s ordinary issued cards are excluded; LOST and a same-order historical stay remain risks', async () => {
    const s = await scenario('CHECK_IN'), target = await handle.db.selectFrom('room_stay').selectAll().where('reservation_id', '=', s.id!).executeTakeFirstOrThrow();
    const own = randomUUID(), lost = randomUUID(), oldStay = randomUUID(), old = randomUUID();
    await handle.db.insertInto('room_stay').values({ id: oldStay, reservation_id: s.id!, room_id: s.roomId, during: range, gender_key: 'MALE', exclusive: true, status: 'CHECKED_OUT', actual_check_in_at: new Date(Date.now() - 3600000), actual_check_out_at: new Date(Date.now() - 1800000) }).execute();
    await handle.db.insertInto('key_card').values([{ id: own, room_stay_id: target.id, state: 'ISSUED' as const }, { id: lost, room_stay_id: target.id, state: 'LOST' as const }, { id: old, room_stay_id: oldStay, state: 'ISSUED' as const }].map(c => ({ ...c, room_id: s.roomId, source: 'MANUAL' as const, issue_kind: 'NEW' as const, valid: `[${day(-1)}T00:00:00+08:00,${day(3)}T12:00:00+08:00)` }))).execute();
    const warning = risk(await write(s.url, s.input)); expect(warning.rooms[0]!.cards.map(c => c.id).sort()).toEqual([lost, old].sort());
    const accepted = await write(s.url, { ...s.input, cardRiskConfirmation: { snapshot: warning.snapshot, confirmed: true } }); expect(accepted.statusCode, accepted.body).toBe(200);
  });
  for (const state of ['UNKNOWN', 'SUCCEEDED'] as const) it.each(['ALLOCATE', 'TEAM_ADD', 'CHECK_IN', 'MOVE', 'WALK_IN'] as const)(`%s cannot acknowledge away a ${state} whole-room checkout before business apply, even with a recorded report`, async kind => {
    const s = await scenario(kind), command = await deviceCommand(s.roomId, state);
    await handle.db.insertInto('device_command_result').values({ command_id: command, result_hash: digest('synthetic-checkout-result'), result: { kind: 'CHECKOUT', outcome: state === 'SUCCEEDED' ? 'SUCCESS' : 'UNKNOWN' } }).execute();
    for (const confirmation of [undefined, { snapshot: 'a'.repeat(64), confirmed: true }]) {
      const result = await write(s.url, { ...s.input, ...(confirmation ? { cardRiskConfirmation: confirmation } : {}) }); expect(result.statusCode, result.body).toBe(409); expect(result.json()).toMatchObject({ code: 'ROOM_DEVICE_EXECUTION_BLOCKED', details: { commandIds: [command] } });
    }
  });
  it.each(['FAILED', 'SUCCEEDED'] as const)('confirmed unbound physical ISSUE cards remain risks after %s, while expired physical rows do not', async state => {
    const s = await scenario('CHECK_IN'), commandId = await deviceCommand(s.roomId, state, 'ISSUE');
    await handle.db.insertInto('device_command_card').values([{ command_id: commandId, ordinal: 0, chip_serial: `synthetic-unbound-${randomUUID()}`, valid: `[${day(-1)}T00:00:00+08:00,${day(2)}T12:00:00+08:00)`, binding_error: 'COMMAND_TARGET_CHANGED' }, { command_id: commandId, ordinal: 1, chip_serial: `synthetic-expired-${randomUUID()}`, valid: `[${day(-4)}T00:00:00+08:00,${day(-2)}T12:00:00+08:00)` }]).execute();
    const warning = risk(await write(s.url, s.input)); expect(warning.rooms[0]!.cards).toEqual([]); expect(warning.rooms[0]!.unboundCards).toEqual([expect.objectContaining({ commandId, ordinal: 0 })]);
    const accepted = await write(s.url, { ...s.input, cardRiskConfirmation: { snapshot: warning.snapshot, confirmed: true } }); expect(accepted.statusCode, accepted.body).toBe(200);
  });
  it('an unresolved ISSUE command requires explicit review before its physical cards are known', async () => {
    const s = await scenario('CHECK_IN'), commandId = await deviceCommand(s.roomId, 'CLAIMED', 'ISSUE');
    const warning = risk(await write(s.url, s.input)); expect(warning.rooms[0]!.commands).toEqual([expect.objectContaining({ id: commandId })]);
  });
  it('the locked commit observes a new card committed while waiting and rejects the stale acknowledgement', async () => {
    const s = await scenario('ALLOCATE'), original = await oldCard(s.roomId), warning = risk(await write(s.url, s.input));
    const old = await handle.db.selectFrom('key_card').selectAll().where('id', '=', original).executeTakeFirstOrThrow();
    const blocker = await handle.pool.connect(); let request: ReturnType<typeof write> | undefined;
    try {
      await blocker.query('BEGIN'); await blocker.query('SELECT id FROM room WHERE id=$1 FOR UPDATE', [s.roomId]);
      await blocker.query("INSERT INTO key_card(id,room_stay_id,room_id,source,issue_kind,valid) VALUES($1,$2,$3,'MANUAL','COPY',$4::tstzrange)", [randomUUID(), old.room_stay_id, s.roomId, old.valid]);
      const pid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() pid')).rows[0]!.pid;
      request = write(s.url, { ...s.input, cardRiskConfirmation: { snapshot: warning.snapshot, confirmed: true } });
      await expect.poll(async () => Number((await handle.pool.query<{ count: string }>('SELECT count(*) FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [pid])).rows[0]!.count), { timeout: 5000 }).toBeGreaterThan(0);
      await blocker.query('COMMIT'); risk(await request, 'CARD_RISK_CONFIRMATION_STALE');
    } finally { await blocker.query('ROLLBACK'); blocker.release(); await request; }
  });

  it('departure-day risk uses configured checkout time and covers the whole departure day when no cutoff is configured', async () => {
    const before = await handle.db.selectFrom('stay_settings').select('card_expiry_local_time').where('singleton', '=', true).executeTakeFirstOrThrow();
    try {
      await handle.db.updateTable('stay_settings').set({ card_expiry_local_time: '12:00:00' }).where('singleton', '=', true).execute();
      const first = await scenario('CHECK_IN');
      const within = await oldCard(first.roomId, { from: `${day(3)}T10:00:00+08:00`, until: `${day(3)}T12:00:00+08:00` });
      await oldCard(first.roomId, { from: `${day(3)}T12:00:00+08:00`, until: `${day(3)}T13:00:00+08:00` });
      expect(risk(await write(first.url, first.input)).rooms[0]!.cards.map(c => c.id)).toEqual([within]);
      await handle.db.updateTable('stay_settings').set({ card_expiry_local_time: null }).where('singleton', '=', true).execute();
      const second = await scenario('CHECK_IN');
      const late = await oldCard(second.roomId, { from: `${day(3)}T20:00:00+08:00`, until: `${day(3)}T23:00:00+08:00` });
      await oldCard(second.roomId, { from: `${day(4)}T00:00:00+08:00`, until: `${day(4)}T01:00:00+08:00` });
      expect(risk(await write(second.url, second.input)).rooms[0]!.cards.map(c => c.id)).toEqual([late]);
    } finally { await handle.db.updateTable('stay_settings').set(before).where('singleton', '=', true).execute(); }
  });
  it('a remaining actual roommate suppresses the whole-room-checkout remedy', async () => {
    const s = await scenario('CHECK_IN'), stay = await handle.db.selectFrom('room_stay').select('id').where('reservation_id', '=', s.id!).executeTakeFirstOrThrow();
    const person = await handle.db.selectFrom('room_stay_occupant').select('id').where('room_stay_id', '=', stay.id).orderBy('id').executeTakeFirstOrThrow();
    await handle.db.transaction().execute(async db => {
      await db.updateTable('room_stay_occupant').set({ actual_check_in_at: new Date(Date.now() - 60000) }).where('id', '=', person.id).execute();
      await db.updateTable('room_stay').set({ status: 'IN_HOUSE', actual_check_in_at: new Date(Date.now() - 60000) }).where('id', '=', stay.id).execute();
    });
    await oldCard(s.roomId); const warning = risk(await write(s.url, s.input));
    expect(warning.rooms[0]).toMatchObject({ occupied: true, remedy: expect.stringContaining('不能') });
  });

});
