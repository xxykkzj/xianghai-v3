import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { DeviceMovePreparationResponseSchema, DeviceMoveOperationReceiptSchema, DeskResponseSchema, CreateDevicePairingResponseSchema, PairDeviceResponseSchema, RoomCheckoutPreviewSchema, type MoveStayInput } from '@hms/contracts';
import { businessDateAt } from '@hms/domain';
import type { EncryptedDraftPayload } from '@hms/domain/server';
import { applyDeviceCommandResult } from '../device-command-business.js';
import { claimCommandOnce, recordDeviceCommandResult } from '../device-command-broker.js';
import { createDevelopmentApplication } from '../dev-application.js';
import { requestHash } from '../security.js';
import { asJson } from '../inventory-common.js';
import { origin, staff, teamFixture } from './team-test-fixtures.js';

let f: Awaited<ReturnType<typeof teamFixture>>, expiry: string | null;
beforeAll(async () => {
  f = await teamFixture();
  expiry = (await f.app.runtime.db.selectFrom('stay_settings').select('card_expiry_local_time').executeTakeFirstOrThrow()).card_expiry_local_time;
  await f.app.runtime.db.updateTable('stay_settings').set({ card_expiry_local_time: '12:00:00' }).execute();
});
afterAll(async () => { if (f) { await f.app.runtime.db.updateTable('stay_settings').set({ card_expiry_local_time: expiry }).execute(); await f.app.close(); } });
const secret = () => `SYNTH${randomUUID().slice(0, 8).replaceAll('-', '').toUpperCase()}ZX`;
const explanation = (number: string) => `合成现场核对，来客误填护照 ${number}，保留原说明供受控核验。`;
const clean = (number: string, ...values: unknown[]) => values.forEach(value => expect(JSON.stringify(value)).not.toContain(number));
async function fixture() {
  const db = f.app.runtime.db, building = randomUUID(), floor = randomUUID(), type = randomUUID(), source = randomUUID(), target = randomUUID(), stay = randomUUID(), reservation = randomUUID();
  const day = businessDateAt(new Date()), to = businessDateAt(new Date(Date.now() + 3 * 86400000)), during = `[${day},${to})`;
  const validFrom = new Date(`${day}T00:00:00+08:00`).toISOString(), validUntil = new Date(`${to}T12:00:00+08:00`).toISOString();
  await db.transaction().execute(async tx => {
    await tx.insertInto('building').values({ id: building, name: syntheticLabel(building), key_mode: 'MANUAL' }).execute();
    await tx.insertInto('floor').values({ id: floor, building_id: building, name: syntheticLabel(floor) }).execute();
    await tx.insertInto('room_type').values({ id: type, name: syntheticLabel(type), default_bed_count: 1, gender_policy: 'ANY' }).execute();
    const sourceBed = randomUUID();
    for (const [id, bed] of [[source, sourceBed], [target, randomUUID()]] as const) {
      await tx.insertInto('room').values({ id, building_id: building, floor_id: floor, room_type_id: type, number: id === source ? '合成隐私原房' : '合成隐私目标', kind: 'GUEST', lock_code: id }).execute();
      await tx.insertInto('bed').values({ id: bed, room_id: id, label: '合成床' }).execute();
    }
    await tx.updateTable('building').set({ key_mode: 'DEVICE' }).where('id', '=', building).execute();
    await tx.insertInto('reservation').values({ id: reservation, reference: reservation, source: 'FRONT_DESK', mode: 'ROOM_BLOCK', during, created_by: staff.front }).execute();
    await tx.insertInto('room_stay').values({ id: stay, reservation_id: reservation, room_id: source, during, exclusive: true, gender_key: 'MALE', status: 'IN_HOUSE', actual_check_in_at: new Date(Date.now() - 60000) }).execute();
    await tx.insertInto('bed_hold').values({ id: randomUUID(), room_stay_id: stay, room_id: source, bed_id: sourceBed, during, active: true }).execute();
  });
  const deskResponse = await f.write('/desks', { name: `合成隐私桌位-${randomUUID().slice(0, 8)}`, buildingIds: [building], staffIds: [staff.front] }, f.admin);
  expect(deskResponse.statusCode, deskResponse.body).toBe(201); const desk = DeskResponseSchema.parse(deskResponse.json()).desk;
  const invite = await f.write('/device-pairings', { deskId: desk.id, expectedDeskVersion: desk.version }, f.admin);
  expect(invite.statusCode, invite.body).toBe(201); const pairing = CreateDevicePairingResponseSchema.parse(invite.json());
  const clientSecret = randomBytes(32).toString('base64url');
  const paired = await f.app.app.inject({ method: 'POST', url: '/api/bridge/pair', headers: { 'idempotency-key': randomUUID() }, payload: { pairingCode: pairing.code, clientSecret, programVersion: '0.9.0' } });
  expect(paired.statusCode, paired.body).toBe(200); const device = PairDeviceResponseSchema.parse(paired.json()).device;
  const authorization = `Device ${device.id}.${clientSecret}`;
  const heartbeat = await f.app.app.inject({ method: 'POST', url: '/api/bridge/heartbeat', headers: { authorization, 'idempotency-key': randomUUID() }, payload: { programVersion: '0.9.0', adapterState: 'READY', executingCommandId: null } });
  expect(heartbeat.statusCode, heartbeat.body).toBe(200);
  const move: MoveStayInput = { scope: 'ROOM', expectedVersion: 1, expectedStayVersion: 1, targetRoomId: target, targetRoomVersion: 1, targetStayId: randomUUID(), allocationMode: 'EXCLUSIVE', targetManualCards: [], occurrence: { kind: 'NOW' }, reason: '合成设备换房' };
  return { building, source, target, stay, reservation, desk, device, authorization, move, validFrom, validUntil };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function prepare(value: Fixture, reason: string, key = randomUUID(), amount = 1) {
  const body = { deskId: value.desk.id, amount, move: { ...value.move, reason } };
  const path = `/reservations/${value.reservation}/stays/${value.stay}/device-move-preparations`;
  const response = await f.write(path, body, f.front, 'POST', key);
  expect(response.statusCode, response.body).toBe(201);
  return { path, body, key, response, prep: DeviceMovePreparationResponseSchema.parse(response.json()).preparation };
}
async function issueResult(value: Fixture, id: string, kind: 'SUCCESS' | 'UNKNOWN', chip?: string) {
  expect((await claimCommandOnce(f.app.runtime.db, value.authorization, randomUUID(), true)).command?.id).toBe(id);
  await recordDeviceCommandResult(f.app.runtime.db, value.authorization, id, randomUUID(), { kind: 'ISSUE', outcome: kind, errorCode: kind === 'SUCCESS' ? null : 'NETWORK_TIMEOUT', cards: chip ? [{ chipSerial: chip, validFrom: value.validFrom, validUntil: value.validUntil }] : [] });
  await applyDeviceCommandResult(f.app.runtime.db, id);
}
async function observedRead(value: Fixture, room: string, chip: string) {
  const response = await f.write('/device-commands', { kind: 'READ', deskId: value.desk.id });
  expect(response.statusCode, response.body).toBe(201); const id = response.json<{ command: { id: string } }>().command.id;
  expect((await claimCommandOnce(f.app.runtime.db, value.authorization, randomUUID(), true)).command?.id).toBe(id);
  await recordDeviceCommandResult(f.app.runtime.db, value.authorization, id, randomUUID(), { kind: 'READ', outcome: 'SUCCESS', errorCode: null, card: { chipSerial: chip, lockCode: room, validFrom: value.validFrom, validUntil: value.validUntil } });
  return id;
}
async function protectedAudit(entityId: string, action: string, reason: string, actorId = staff.front) {
  const events = await f.app.runtime.db.selectFrom('audit_event').selectAll().where('entity_id', '=', entityId).where('action', '=', action).execute();
  expect(events).toHaveLength(1); const event = events[0]!, body = event.before_after as unknown as { reasonProtected: EncryptedDraftPayload };
  expect(body.reasonProtected).toBeDefined();
  expect(f.app.runtime.personalData!.auditReasons.decrypt(body.reasonProtected, { eventId: event.id, actorId })).toMatchObject({ reason });
  expect(() => f.app.runtime.personalData!.auditReasons.decrypt(body.reasonProtected, { eventId: randomUUID(), actorId })).toThrow();
  expect(() => f.app.runtime.personalData!.auditReasons.decrypt(body.reasonProtected, { eventId: event.id, actorId: randomUUID() })).toThrow();
  return event;
}
async function receipt(key: string) { return f.app.runtime.db.selectFrom('idempotency').selectAll().where('key', '=', key).executeTakeFirstOrThrow(); }

describe('IDC-04 OPS-01 DEV-05 device reasons use event-bound protection with real HTTP and PG', () => {
  it('device MOVE prepare, lost-response receipt and final commit keep the original reason protected and the immutable intent unchanged', async () => {
    const value = await fixture(), number = secret(), reason = explanation(number), prepared = await prepare(value, reason);
    const saved = await f.app.runtime.db.selectFrom('device_move_preparation').selectAll().where('id', '=', prepared.prep.id).executeTakeFirstOrThrow();
    const recovered = await f.read(`/device-move-operations/${prepared.key}`); expect(recovered.statusCode, recovered.body).toBe(200);
    const read = await f.read(`/device-move-preparations/${prepared.prep.id}`); expect(read.statusCode, read.body).toBe(200);
    clean(number, saved, prepared.response.json(), recovered.json(), read.json(), await receipt(prepared.key));
    expect((await receipt(prepared.key)).request_hash).not.toBe(requestHash(prepared.body));
    await protectedAudit(prepared.prep.id, 'device-move.prepared', reason);
    await expect(f.app.runtime.db.updateTable('device_move_preparation').set({ reason_event_id: null }).where('id', '=', prepared.prep.id).execute()).rejects.toThrow();
    expect((await f.write(prepared.path, prepared.body, f.front, 'POST', prepared.key)).json()).toEqual(prepared.response.json());
    expect((await f.write(prepared.path, { ...prepared.body, move: { ...prepared.body.move, reason: '另一条合成理由' } }, f.front, 'POST', prepared.key)).statusCode).toBe(409);
    await issueResult(value, prepared.prep.commandId, 'SUCCESS', randomUUID());
    const restored = DeviceMoveOperationReceiptSchema.parse(recovered.json()); expect(restored.state).toBe('COMPLETED');
    const current = DeviceMovePreparationResponseSchema.parse((await f.read(`/device-move-preparations/${prepared.prep.id}`)).json()).preparation;
    const finalBody = { ...current.move, devicePreparationId: current.id }, finalKey = randomUUID();
    for (const change of [{ reason: '不能替换原理由' }, { targetStayId: randomUUID() }, { expectedVersion: 2 }, { targetRoomVersion: 2 }]) {
      const tampered = await f.write(`/reservations/${value.reservation}/stays/${value.stay}/move`, { ...finalBody, ...change });
      expect(tampered.statusCode, tampered.body).toBe(409);
    }
    const moved = await f.write(`/reservations/${value.reservation}/stays/${value.stay}/move`, finalBody, f.front, 'POST', finalKey);
    expect(moved.statusCode, moved.body).toBe(200);
    expect((await f.write(`/reservations/${value.reservation}/stays/${value.stay}/move`, finalBody, f.front, 'POST', finalKey)).json()).toEqual(moved.json());
    const operationId = moved.json<{ operation: { id: string } }>().operation.id;
    const event = await f.app.runtime.db.selectFrom('reservation_event').selectAll().where('id', '=', operationId).executeTakeFirstOrThrow();
    const details = event.details as unknown as { reasonProtected: EncryptedDraftPayload };
    expect(f.app.runtime.personalData!.auditReasons.decrypt(details.reasonProtected, { eventId: event.id, actorId: staff.front })).toMatchObject({ reason });
    clean(number, moved.json(), await receipt(finalKey), await f.app.runtime.db.selectFrom('room_stay').selectAll().where('reservation_id', '=', value.reservation).execute(), await f.app.runtime.db.selectFrom('stay_event').selectAll().where('room_stay_id', 'in', [value.stay, value.move.targetStayId]).execute(), await f.app.runtime.db.selectFrom('reservation_event').selectAll().where('reservation_id', '=', value.reservation).execute());
  });

  it('ordinary unknown ISSUE registration protects arbitrary passport text in reconciliation, card event and audit while retaining same-key recovery', async () => {
    const value = await fixture(), number = secret(), reason = explanation(number);
    const created = await f.write('/device-commands', { kind: 'ISSUE', deskId: value.desk.id, roomStayId: value.stay, expectedStayVersion: 1, amount: 1 }); expect(created.statusCode, created.body).toBe(201);
    const id = created.json<{ command: { id: string } }>().command.id; await issueResult(value, id, 'UNKNOWN');
    const readCommandId = await observedRead(value, value.source, randomUUID()), body = { readCommandId, decision: 'REGISTER_CARD', expectedStayVersion: 1, reason, confirmedPhysicalReview: true }, key = randomUUID();
    const done = await f.write(`/device-commands/${id}/reconciliations`, body, f.front, 'POST', key); expect(done.statusCode, done.body).toBe(201);
    const reconciliation = await f.app.runtime.db.selectFrom('device_command_reconciliation').selectAll().where('command_id', '=', id).execute();
    const cardIds = reconciliation.flatMap(r => r.key_card_id ? [r.key_card_id] : []);
    clean(number, done.json(), reconciliation, await f.app.runtime.db.selectFrom('key_card_event').selectAll().where('key_card_id', 'in', cardIds).execute(), await f.app.runtime.db.selectFrom('audit_event').selectAll().where('entity_id', '=', id).execute(), await receipt(key));
    await protectedAudit(id, 'device-command.reconciled', reason);
    expect((await receipt(key)).request_hash).not.toBe(requestHash(body));
    expect((await f.write(`/device-commands/${id}/reconciliations`, body, f.front, 'POST', key)).json()).toEqual(done.json());
    expect((await f.write(`/device-commands/${id}/reconciliations`, { ...body, reason: '不同理由仍必须冲突' }, f.front, 'POST', key)).statusCode).toBe(409);
  });

  it('MOVE pre-commit registration and consumed-card recovery protect both reason paths without changing physical facts', async () => {
    const value = await fixture(), prepared = await prepare(value, '合成已核对换房', randomUUID(), 2); await issueResult(value, prepared.prep.commandId, 'UNKNOWN');
    const firstNumber = secret(), firstReason = explanation(firstNumber), firstRead = await observedRead(value, value.target, randomUUID());
    const registered = await f.write(`/device-move-preparations/${prepared.prep.id}/reconciliations`, { commandId: prepared.prep.commandId, readCommandId: firstRead, decision: 'REGISTER_CARD', reason: firstReason, confirmedPhysicalReview: true }); expect(registered.statusCode, registered.body).toBe(201);
    clean(firstNumber, registered.json(), await f.app.runtime.db.selectFrom('device_move_reconciliation').selectAll().where('preparation_id', '=', prepared.prep.id).execute());
    await protectedAudit(prepared.prep.id, 'device-move.reconciled', firstReason);
    const input = { ...DeviceMovePreparationResponseSchema.parse(registered.json()).preparation.move, devicePreparationId: prepared.prep.id };
    const preview = await f.write(`/reservations/${value.reservation}/stays/${value.stay}/move/preview`, input); expect(preview.statusCode, preview.body).toBe(200);
    const cardRisk = preview.json<{ cardRisk: { snapshot: string } }>().cardRisk;
    const moved = await f.write(`/reservations/${value.reservation}/stays/${value.stay}/move`, { ...input, cardRiskConfirmation: { snapshot: cardRisk.snapshot, confirmed: true } }); expect(moved.statusCode, moved.body).toBe(200);
    const secondNumber = secret(), secondReason = explanation(secondNumber), readCommandId = await observedRead(value, value.target, randomUUID());
    const current = DeviceMovePreparationResponseSchema.parse((await f.read(`/device-move-preparations/${prepared.prep.id}`)).json()).preparation;
    const key = randomUUID(), body = { commandId: prepared.prep.commandId, readCommandId, expectedTargetStayVersion: current.currentTargetStayVersion, confirmedPhysicalReview: true, reason: secondReason };
    const recovered = await f.write(`/device-move-preparations/${prepared.prep.id}/recoveries`, body, f.front, 'POST', key); expect(recovered.statusCode, recovered.body).toBe(201);
    const cards = await f.app.runtime.db.selectFrom('key_card').selectAll().where('room_stay_id', '=', value.move.targetStayId).execute(); expect(cards).toHaveLength(2);
    clean(secondNumber, recovered.json(), await receipt(key), await f.app.runtime.db.selectFrom('device_move_reconciliation').selectAll().where('preparation_id', '=', prepared.prep.id).execute(), await f.app.runtime.db.selectFrom('key_card_event').selectAll().where('key_card_id', 'in', cards.map(c => c.id)).execute());
    await protectedAudit(prepared.prep.id, 'device-move.consumed-card.recovered', secondReason);
  });

  it('manual whole-room completion retains an encrypted reason and no plaintext card-event or recoverable receipt copy', async () => {
    const value = await fixture(), db = f.app.runtime.db, card = randomUUID(), number = secret(), reason = explanation(number);
    await db.insertInto('key_card').values({ id: card, room_stay_id: value.stay, room_id: value.source, source: 'DEVICE', chip_serial: randomUUID(), lock_code_snapshot: value.source, issue_kind: 'NEW', valid: `[${value.validFrom},${value.validUntil})`, issued_by: staff.front }).execute();
    const departed = await f.write(`/reservations/${value.reservation}/stays/check-out`, { expectedVersion: 1, selections: [{ scope: 'ROOM', stayId: value.stay, expectedStayVersion: 1, returnCardIds: [], capacityDisposition: 'RELEASE' }], occurrence: { kind: 'NOW' } }); expect(departed.statusCode, departed.body).toBe(200);
    const preview = RoomCheckoutPreviewSchema.parse((await f.read(`/rooms/${value.source}/lock-checkout-preview`)).json());
    const body = { snapshot: preview.snapshot, impactConfirmation: { snapshot: preview.impact.snapshot, confirmed: true }, confirmedPerformed: true, reason }, key = randomUUID();
    const result = await f.write(`/rooms/${value.source}/confirm-lock-checkout`, body, f.front, 'POST', key); expect(result.statusCode, result.body).toBe(200);
    const intent = result.json<{ intent: { id: string } }>().intent;
    clean(number, result.json(), (await f.read(`/rooms/checkout-operations/${key}`)).json(), await receipt(key), await db.selectFrom('key_card_event').selectAll().where('key_card_id', '=', card).execute(), await db.selectFrom('audit_event').selectAll().where('entity_id', '=', intent.id).execute());
    await protectedAudit(intent.id, 'room.checkout.completed', reason);
    expect((await f.write(`/rooms/${value.source}/confirm-lock-checkout`, body, f.front, 'POST', key)).json()).toEqual(result.json());
  });

  it.each(['device', 'pairing'] as const)('administrator %s revocation stores event-bound reason protection rather than a regex-redacted passport', async kind => {
    const value = await fixture(), number = secret(), reason = explanation(number);
    const invite = kind === 'pairing' ? await f.write('/device-pairings', { deskId: value.desk.id, expectedDeskVersion: value.desk.version }, f.admin) : null;
    if (invite) expect(invite.statusCode, invite.body).toBe(201);
    const id = invite ? CreateDevicePairingResponseSchema.parse(invite.json()).pairing.id : value.device.id;
    const path = kind === 'pairing' ? `/device-pairings/${id}/revoke` : `/devices/${id}/revoke`, body = kind === 'pairing' ? { reason } : { expectedVersion: value.device.version, reason }, key = randomUUID();
    const response = await f.write(path, body, f.admin, 'POST', key); expect(response.statusCode, response.body).toBe(200);
    clean(number, response.json(), await receipt(key), await f.app.runtime.db.selectFrom('audit_event').selectAll().where('entity_id', '=', id).execute());
    await protectedAudit(id, kind === 'pairing' ? 'device.pairing.revoked' : 'device.revoked', reason, staff.admin);
    expect((await receipt(key)).request_hash).not.toBe(requestHash(body));
    expect((await f.write(path, body, f.admin, 'POST', key)).json()).toEqual(response.json());
  });

  it('missing protection keys return uncached 503 and roll back device revocation; the exact original UUID can succeed after configuration recovery', async () => {
    const value = await fixture(), number = secret(), reason = explanation(number), key = randomUUID(), body = { expectedVersion: value.device.version, reason };
    const app = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: false, developmentKey: 'synthetic-device-reason-no-keys-session-key' });
    try {
      const response = await app.app.inject({ method: 'POST', url: `/api/devices/${value.device.id}/revoke`, payload: body, headers: { origin, cookie: f.admin.cookie, 'x-csrf-token': f.admin.csrf, 'idempotency-key': key } });
      expect(response.statusCode, response.body).toBe(503); expect(response.json()).toMatchObject({ code: 'PERSONAL_DATA_UNAVAILABLE' }); clean(number, response.json());
      expect(await f.app.runtime.db.selectFrom('idempotency').select('key').where('key', '=', key).execute()).toEqual([]);
      expect((await f.app.runtime.db.selectFrom('device').select('revoked_at').where('id', '=', value.device.id).executeTakeFirstOrThrow()).revoked_at).toBeNull();
    } finally { await app.close(); }
    const response = await f.write(`/devices/${value.device.id}/revoke`, body, f.admin, 'POST', key); expect(response.statusCode, response.body).toBe(200);
  });

  it('an unavailable old reason key makes prepared MOVE preview and final fail with uncached 503, preserving the original room and same-key retry', async () => {
    const value = await fixture(), number = secret(), prepared = await prepare(value, explanation(number));
    await issueResult(value, prepared.prep.commandId, 'SUCCESS', randomUUID());
    const current = DeviceMovePreparationResponseSchema.parse((await f.read(`/device-move-preparations/${prepared.prep.id}`)).json()).preparation;
    const body = { ...current.move, devicePreparationId: current.id }, key = randomUUID();
    const broken = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: false, developmentKey: 'synthetic-device-reason-wrong-keys-session-key', personalData: { ...integrationPersonalDataConfig(), draftEncryptionKeys: { ...integrationPersonalDataConfig().draftEncryptionKeys, 'synthetic-v1': Buffer.alloc(32, 99) } } });
    try {
      for (const suffix of ['/preview', '']) {
        const response = await broken.app.inject({ method: 'POST', url: `/api/reservations/${value.reservation}/stays/${value.stay}/move${suffix}`, payload: body, headers: { origin, cookie: f.front.cookie, 'x-csrf-token': f.front.csrf, 'idempotency-key': key } });
        expect(response.statusCode, response.body).toBe(503); clean(number, response.json());
        expect(await f.app.runtime.db.selectFrom('idempotency').select('key').where('key', '=', key).execute()).toEqual([]);
      }
      expect((await f.app.runtime.db.selectFrom('room_stay').select('status').where('id', '=', value.stay).executeTakeFirstOrThrow()).status).toBe('IN_HOUSE');
      expect(await f.app.runtime.db.selectFrom('room_stay').select('id').where('id', '=', value.move.targetStayId).execute()).toEqual([]);
    } finally { await broken.close(); }
    const response = await f.write(`/reservations/${value.reservation}/stays/${value.stay}/move`, body, f.front, 'POST', key); expect(response.statusCode, response.body).toBe(200);
  });

  it('legacy prepared MOVE and successful receipt are safely projected without rewriting immutable history, and still complete the same original intent', async () => {
    const value = await fixture(), db = f.app.runtime.db, number = secret(), reason = explanation(number), id = randomUUID(), commandId = randomUUID(), key = randomUUID();
    const move = { ...value.move, reason }, body = { deskId: value.desk.id, amount: 1, move };
    await db.insertInto('device_move_preparation').values({ id, actor_id: staff.front, desk_id: value.desk.id, reservation_id: value.reservation, source_stay_id: value.stay, source_room_id: value.source, target_room_id: value.target, target_stay_id: value.move.targetStayId, move: asJson(move), move_hash: requestHash(move), during: `[${businessDateAt(new Date())},${businessDateAt(new Date(Date.now() + 3 * 86400000))})`, lock_code: value.target, expiry_local_time: '12:00' }).execute();
    await db.insertInto('device_command').values({ id: commandId, actor_id: staff.front, desk_id: value.desk.id, target_device_id: value.device.id, room_id: value.target, kind: 'ISSUE', payload: asJson({ kind: 'ISSUE', lockCode: value.target, amount: 1, issueKind: 'NEW', validFrom: value.validFrom, validUntil: value.validUntil }), context: { kind: 'MOVE', preparationId: id } }).execute();
    await db.insertInto('device_move_command').values({ command_id: commandId, preparation_id: id }).execute();
    const live = await f.read(`/device-move-preparations/${id}`); expect(live.statusCode, live.body).toBe(200); clean(number, live.json());
    const preparation = DeviceMovePreparationResponseSchema.parse(live.json()).preparation;
    const oldResponse = asJson({ preparation: { ...preparation, move } });
    await db.insertInto('idempotency').values({ actor_id: staff.front, operation: `device-move.prepare:${value.reservation}:${value.stay}`, key, request_hash: requestHash(body), response: oldResponse, status_code: 201 }).execute();
    const recovered = await f.read(`/device-move-operations/${key}`); expect(recovered.statusCode, recovered.body).toBe(200); clean(number, recovered.json());
    const replay = await f.write(`/reservations/${value.reservation}/stays/${value.stay}/device-move-preparations`, body, f.front, 'POST', key); expect(replay.statusCode, replay.body).toBe(201); clean(number, replay.json());
    expect((await receipt(key)).response).toEqual(oldResponse);
    expect((await db.selectFrom('device_move_preparation').select('move').where('id', '=', id).executeTakeFirstOrThrow()).move).toEqual(move);
    expect((await f.write(`/reservations/${value.reservation}/stays/${value.stay}/device-move-preparations`, { ...body, move: { ...move, reason: '不能替换历史理由' } }, f.front, 'POST', key)).statusCode).toBe(409);
    await issueResult(value, commandId, 'SUCCESS', randomUUID());
    const final = await f.write(`/reservations/${value.reservation}/stays/${value.stay}/move`, { ...preparation.move, devicePreparationId: id }); expect(final.statusCode, final.body).toBe(200); clean(number, final.json());
  });
});
