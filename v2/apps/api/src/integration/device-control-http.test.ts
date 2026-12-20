import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { deviceReasonTestConfig } from './device-reason-test-services.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { DeviceClaimResponseSchema, StaffDeviceCommandResponseSchema, BuildingResponseSchema, CreateDevicePairingResponseSchema, DeskResponseSchema, DesksResponseSchema, DevicesResponseSchema, DevicePairingsResponseSchema, DeviceOperationReceiptSchema, PairDeviceResponseSchema } from '@hms/contracts';
import { createDevelopmentApplication } from '../dev-application.js';
let application: Awaited<ReturnType<typeof createDevelopmentApplication>>;
const origin = 'http://127.0.0.1:5173';
const adminId = '00000000-0000-4000-8000-000000000001';
const frontId = '00000000-0000-4000-8000-000000000002';
const housekeepingId = '00000000-0000-4000-8000-000000000003';
type WebIdentity = { cookie: string; csrf: string };
let admin: WebIdentity, front: WebIdentity, housekeeping: WebIdentity;
async function login(id: string) {
  const response = await application.app.inject({ method: 'POST', url: '/api/dev/login', headers: { origin, 'idempotency-key': randomUUID() }, payload: { staffId: id } });
  expect(response.statusCode).toBe(201);
  return { cookie: response.cookies.map(value => `${value.name}=${value.value}`).join('; '), csrf: response.json<{ csrfToken: string }>().csrfToken };
}
const write = (url: string, payload: object, key = randomUUID(), identity = admin) => application.app.inject({ method: 'POST', url: `/api${url}`, payload, headers: { origin, cookie: identity.cookie, 'x-csrf-token': identity.csrf, 'idempotency-key': key } });
const bridge = (url: string, payload: object, authorization?: string, key = randomUUID()) => application.app.inject({ method: 'POST', url: `/api/bridge${url}`, payload, headers: { 'idempotency-key': key, ...(authorization ? { authorization } : {}) } });
const heartbeat = { programVersion: '0.8.0', adapterState: 'READY', executingCommandId: null };
async function desk(staffIds = [frontId]) {
  const buildingResponse = await write('/buildings', { name: `合成设备楼栋-${syntheticLabel()}`, keyMode: 'MANUAL' });
  expect(buildingResponse.statusCode, buildingResponse.body).toBe(201);
  const building = BuildingResponseSchema.parse(buildingResponse.json()).building;
  const body = { name: `合成桌位-${syntheticLabel()}`, buildingIds: [building.id], staffIds };
  const response = await write('/desks', body); expect(response.statusCode, response.body).toBe(201);
  return DeskResponseSchema.parse(response.json()).desk;
}
async function pair(staffIds = [frontId]) {
  const assigned = await desk(staffIds);
  const inviteKey = randomUUID();
  const invitationResponse = await write('/device-pairings', { deskId: assigned.id, expectedDeskVersion: assigned.version }, inviteKey);
  expect(invitationResponse.statusCode, invitationResponse.body).toBe(201);
  const invitation = CreateDevicePairingResponseSchema.parse(invitationResponse.json());
  expect(invitation.code).not.toBeNull();
  const input = { pairingCode: invitation.code!, clientSecret: randomBytes(32).toString('base64url'), programVersion: '0.8.0' };
  const pairKey = randomUUID();
  const response = await bridge('/pair', input, undefined, pairKey); expect(response.statusCode, response.body).toBe(200);
  const device = PairDeviceResponseSchema.parse(response.json()).device;
  return { assigned, inviteKey, invitation, input, pairKey, device, authorization: `Device ${device.id}.${input.clientSecret}` };
}
beforeAll(async () => {
  application = await createDevelopmentApplication({personalData:deviceReasonTestConfig, connectionString: inject('databaseUrl'), origin, secureCookies: false, developmentKey: 'synthetic-m8-device-http-session-key' });
  admin = await login(adminId); front = await login(frontId); housekeeping = await login(housekeepingId);
});
afterAll(async () => application?.close());
describe('DEV-02 DEV-04 DEV-05 IAM-02 device control real HTTP', () => {
  it('admin pairing returns a code once and lost exchange responses recover the same device without credential receipts', async () => {
    const value = await pair();
    const repeatInvite = await write('/device-pairings', { deskId: value.assigned.id, expectedDeskVersion: value.assigned.version }, value.inviteKey);
    expect(repeatInvite.statusCode, repeatInvite.body).toBe(201);
    expect(repeatInvite.json()).toMatchObject({ code: null, codeAvailable: false });
    const repeatPair = await bridge('/pair', value.input, undefined, value.pairKey);
    expect(repeatPair.statusCode, repeatPair.body).toBe(200);
    expect(PairDeviceResponseSchema.parse(repeatPair.json()).device.id).toBe(value.device.id);
    const stored = await application.runtime.db.selectFrom('device').selectAll().where('id', '=', value.device.id).executeTakeFirstOrThrow();
    const pairings = await application.runtime.db.selectFrom('device_pairing').selectAll().where('id', '=', value.invitation.pairing.id).execute();
    const receipts = await application.runtime.db.selectFrom('idempotency').selectAll().where('actor_id', '=', adminId).execute();
    const audits = await application.runtime.db.selectFrom('audit_event').selectAll().where('entity_id', 'in', [value.device.id, value.invitation.pairing.id]).execute();
    for (const persisted of [stored, pairings, receipts, audits, repeatPair.json()]) {
      expect(JSON.stringify(persisted)).not.toContain(value.input.clientSecret);
      expect(JSON.stringify(persisted)).not.toContain(value.input.pairingCode);
    }
    const listing = await application.app.inject({ url: '/api/device-pairings', headers: { cookie: admin.cookie } });
    expect(listing.statusCode, listing.body).toBe(200); DevicePairingsResponseSchema.parse(listing.json());
    expect(listing.body).not.toContain(value.input.pairingCode);
    const receipt = await application.app.inject({ url: `/api/devices/operations/${value.inviteKey}`, headers: { cookie: admin.cookie } });
    expect(receipt.statusCode, receipt.body).toBe(200);
    expect(DeviceOperationReceiptSchema.parse(receipt.json())).toMatchObject({ state: 'COMPLETED', status: 201, body: { code: null, codeAvailable: false } });
    expect(receipt.body).not.toContain(value.input.pairingCode);
    expect((await application.app.inject({ url: `/api/devices/operations/${value.inviteKey}`, headers: { cookie: front.cookie } })).statusCode).toBe(403);
    expect((await application.app.inject({ url: `/api/devices/operations/${randomUUID()}`, headers: { cookie: admin.cookie } })).json()).toEqual({ state: 'NOT_FOUND' });
  });
  it('device auth cannot reach employee routes and employee cookies cannot substitute for device credentials', async () => {
    const value = await pair();
    expect((await bridge('/heartbeat', heartbeat, value.authorization)).statusCode).toBe(200);
    expect((await application.app.inject({ url: '/api/desks', headers: { authorization: value.authorization } })).statusCode).toBe(401);
    expect((await application.app.inject({ method: 'POST', url: '/api/bridge/heartbeat', payload: heartbeat, headers: { origin, cookie: admin.cookie, 'x-csrf-token': admin.csrf, 'idempotency-key': randomUUID() } })).statusCode).toBe(401);
    expect((await bridge('/heartbeat', heartbeat, `Bearer ${value.input.clientSecret}`)).statusCode).toBe(401);
    expect((await bridge('/heartbeat', heartbeat, `Device ${randomUUID()}.${value.input.clientSecret}`)).statusCode).toBe(401);
    const noKey = await application.app.inject({ method: 'POST', url: '/api/bridge/heartbeat', payload: heartbeat, headers: { authorization: value.authorization } });
    expect(noKey.statusCode).toBe(400);
    const extra = await bridge('/heartbeat', { ...heartbeat, guestName: '合成越界字段' }, value.authorization); expect(extra.statusCode).toBe(400);
  });
  it('current assignments bound listing and only administrators create or revoke devices', async () => {
    const value = await pair(); const hidden = await desk([]);
    const desksResponse = await application.app.inject({ url: '/api/desks', headers: { cookie: front.cookie } });
    expect(desksResponse.statusCode).toBe(200); const visible = DesksResponseSchema.parse(desksResponse.json()).desks;
    expect(visible.some(item => item.id === value.assigned.id)).toBe(true); expect(visible.some(item => item.id === hidden.id)).toBe(false);
    const devices = await application.app.inject({ url: '/api/devices', headers: { cookie: front.cookie } }); expect(devices.statusCode).toBe(200);
    expect(DevicesResponseSchema.parse(devices.json()).devices.some(item => item.id === value.device.id)).toBe(true);
    expect((await write('/device-pairings', { deskId: value.assigned.id, expectedDeskVersion: value.assigned.version }, randomUUID(), front)).statusCode).toBe(403);
    expect((await write(`/devices/${value.device.id}/revoke`, { expectedVersion: value.device.version, reason: '合成前台越权' }, randomUUID(), front)).statusCode).toBe(403);
    expect((await application.app.inject({ url: '/api/devices', headers: { cookie: housekeeping.cookie } })).statusCode).toBe(403);
    expect((await bridge('/heartbeat', heartbeat, value.authorization)).statusCode).toBe(200);
  });
  it('revocation takes effect even for a previously accepted idempotency key and requires a fresh pairing', async () => {
    const value = await pair(), key = randomUUID();
    expect((await bridge('/heartbeat', heartbeat, value.authorization, key)).statusCode).toBe(200);
    const revoked = await write(`/devices/${value.device.id}/revoke`, { expectedVersion: value.device.version, reason: '合成设备退役' }); expect(revoked.statusCode, revoked.body).toBe(200);
    expect((await bridge('/heartbeat', heartbeat, value.authorization, key)).statusCode).toBe(403);
    expect((await bridge('/pair', value.input, undefined, value.pairKey)).statusCode).toBe(403);
    const devices = await application.app.inject({ url: '/api/devices', headers: { cookie: admin.cookie } });
    expect(DevicesResponseSchema.parse(devices.json()).devices.find(item => item.id === value.device.id)).toMatchObject({ state: 'REVOKED', online: false });
  });
  it('admin writes require same-origin CSRF and current authority before idempotent replay', async () => {
    const assigned = await desk(), key = randomUUID(), input = { deskId: assigned.id, expectedDeskVersion: assigned.version };
    const missingCsrf = await application.app.inject({ method: 'POST', url: '/api/device-pairings', payload: input, headers: { origin, cookie: admin.cookie, 'idempotency-key': key } });
    expect(missingCsrf.statusCode).toBe(403);
    const missingOrigin = await application.app.inject({ method: 'POST', url: '/api/device-pairings', payload: input, headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrf, 'idempotency-key': key } }); expect(missingOrigin.statusCode).toBe(403);
    expect(await application.runtime.db.selectFrom('device_pairing').select('id').where('desk_id', '=', assigned.id).execute()).toHaveLength(0);
    const temporaryId = '00000000-0000-4000-8000-000000000004';
    const originalRoles = await application.runtime.db.selectFrom('staff_role').selectAll().where('staff_id', '=', temporaryId).execute();
    try {
      await application.runtime.db.deleteFrom('staff_role').where('staff_id', '=', temporaryId).execute();
      await application.runtime.db.insertInto('staff_role').values({ staff_id: temporaryId, role: 'ADMIN' }).execute();
      const temporary = await login(temporaryId);
      expect((await write('/device-pairings', input, key, temporary)).statusCode).toBe(201);
      await application.runtime.db.deleteFrom('staff_role').where('staff_id', '=', temporaryId).execute();
      expect((await write('/device-pairings', input, key, temporary)).statusCode).toBe(403);
    } finally {
      await application.runtime.db.deleteFrom('staff_role').where('staff_id', '=', temporaryId).execute();
      if (originalRoles.length) await application.runtime.db.insertInto('staff_role').values(originalRoles).execute();
    }
  });
});

describe('KEY-04 KEY-05 DEV-05 authenticated bridge HTTP command transport', () => {
  it('leases a real staff command, durably accepts identical results, and keeps command receipts out of admin control receipts', async () => {
    const value = await pair([adminId]);
    expect((await bridge('/heartbeat', heartbeat, value.authorization)).statusCode).toBe(200);
    const operationKey = randomUUID();
    const create = await write('/device-commands', { kind: 'READ', deskId: value.assigned.id }, operationKey);
    expect(create.statusCode, create.body).toBe(201);
    const command = StaffDeviceCommandResponseSchema.parse(create.json()).command;
    const invalidClaim = await bridge('/commands/claim', { extra: true }, value.authorization);
    expect(invalidClaim.statusCode).toBe(400);
    const lease = await bridge('/commands/claim', {}, value.authorization);
    expect(lease.statusCode, lease.body).toBe(200);
    expect(DeviceClaimResponseSchema.parse(lease.json()).command?.id).toBe(command.id);
    const resultKey = randomUUID(), payload = { kind: 'READ', outcome: 'FAILED', errorCode: 'NO_CARD', card: null };
    for (let i = 0; i < 2; i++) {
      const response = await bridge(`/commands/${command.id}/result`, payload, value.authorization, resultKey);
      expect(response.statusCode, response.body).toBe(200); expect(response.json()).toEqual({ accepted: true });
    }
    const altered = await bridge(`/commands/${command.id}/result`, { ...payload, errorCode: 'NETWORK_TIMEOUT' }, value.authorization);
    expect(altered.statusCode).toBe(409); expect(altered.json()).toMatchObject({ code: 'COMMAND_RESULT_CONFLICT' });
    const privateRead = await application.app.inject({ url: `/api/device-commands/${command.id}`, headers: { cookie: admin.cookie } });
    expect(privateRead.statusCode, privateRead.body).toBe(200);
    expect(StaffDeviceCommandResponseSchema.parse(privateRead.json()).command).toMatchObject({ state: 'FAILED', businessState: 'NO_CHANGE', result: payload });
    const controlReceipt = await application.app.inject({ url: `/api/devices/operations/${operationKey}`, headers: { cookie: admin.cookie } });
    expect(controlReceipt.statusCode, controlReceipt.body).toBe(200); expect(controlReceipt.json()).toEqual({ state: 'NOT_FOUND' });
    const device = (await application.runtime.db.selectFrom('device').select('version').where('id', '=', value.device.id).executeTakeFirstOrThrow());
    expect((await write(`/devices/${value.device.id}/revoke`, { expectedVersion: device.version, reason: '合成撤销' })).statusCode).toBe(200);
    const revoked = await bridge(`/commands/${command.id}/result`, payload, value.authorization, resultKey);
    expect(revoked.statusCode).toBe(403); expect(revoked.json()).toMatchObject({ code: 'DEVICE_REVOKED' });
  });
});
