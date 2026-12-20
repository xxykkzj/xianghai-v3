import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { DeskResponseSchema, CreateDevicePairingResponseSchema, PairDeviceResponseSchema, RoomCheckoutPreviewSchema } from '@hms/contracts';
import { businessDateAt } from '@hms/domain';
import type { EncryptedDraftPayload } from '@hms/domain/server';
import { applyDeviceCommandResult } from '../device-command-business.js';
import { claimCommandOnce, recordDeviceCommandResult } from '../device-command-broker.js';
import { createDevelopmentApplication } from '../dev-application.js';
import { requestHash } from '../security.js';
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
  return { building, source, target, stay, reservation, desk, device, authorization, validFrom, validUntil };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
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
});
