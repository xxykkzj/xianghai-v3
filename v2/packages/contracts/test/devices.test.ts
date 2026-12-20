import { describe, expect, it } from 'vitest';
import { CreateDeskSchema, PairDeviceSchema, DeviceSchema, DeviceHeartbeatSchema, IssueDevicePayloadSchema, DeviceCommandResultSchema } from '../src/devices.js';
const id = 'a0000000-0000-4000-8000-000000000001';
const from = '2026-10-04T00:00:00+08:00';
const until = '2026-10-05T12:00:00+08:00';
describe('DEV-02/04/05/06 and KEY-04 normalized device boundary', () => {
  it('requires explicit unique room-building and staff scopes for a desk', () => {
    expect(CreateDeskSchema.safeParse({ name: '合成前台甲', buildingIds: [id], staffIds: [] }).success).toBe(true);
    expect(CreateDeskSchema.safeParse({ name: '合成前台甲', buildingIds: [id, id], staffIds: [] }).success).toBe(false);
    expect(CreateDeskSchema.safeParse({ name: '合成前台甲', buildingIds: [], staffIds: [] }).success).toBe(false);
  });
  it('uses a high-entropy client secret at pairing and never includes it in public device DTOs', () => {
    expect(PairDeviceSchema.safeParse({ pairingCode: 'A'.repeat(43), clientSecret: 'B'.repeat(43), programVersion: '0.1.0' }).success).toBe(true);
    expect(PairDeviceSchema.safeParse({ pairingCode: '123456', clientSecret: 'password', programVersion: '0.1.0' }).success).toBe(false);
    const dto = { id, deskId: id, version: 1, state: 'ACTIVE', programVersion: '0.1.0', lastSeenAt: null, online: false, adapterState: 'UNKNOWN', createdAt: from, revokedAt: null };
    expect(DeviceSchema.safeParse(dto).success).toBe(true);
    expect(DeviceSchema.safeParse({ ...dto, clientSecret: 'B'.repeat(43) }).success).toBe(false);
  });
  it('keeps heartbeat payloads free of guest fields and client-supplied liveness timestamps', () => {
    const heartbeat = { programVersion: '0.1.0', adapterState: 'READY', executingCommandId: null };
    expect(DeviceHeartbeatSchema.safeParse(heartbeat).success).toBe(true);
    expect(DeviceHeartbeatSchema.safeParse({ ...heartbeat, guestName: '合成来客' }).success).toBe(false);
    expect(DeviceHeartbeatSchema.safeParse({ ...heartbeat, lastSeenAt: until }).success).toBe(false);
  });
  it('uses one issue kind for an entire bounded batch and validates the interval', () => {
    const payload = { kind: 'ISSUE', lockCode: 'SYNTH-A201', amount: 4, issueKind: 'NEW', validFrom: from, validUntil: until };
    expect(IssueDevicePayloadSchema.safeParse(payload).success).toBe(true);
    expect(IssueDevicePayloadSchema.safeParse({ ...payload, amount: 0 }).success).toBe(false);
    expect(IssueDevicePayloadSchema.safeParse({ ...payload, amount: 1.5 }).success).toBe(false);
    expect(IssueDevicePayloadSchema.safeParse({ ...payload, validUntil: from }).success).toBe(false);
    expect(IssueDevicePayloadSchema.safeParse({ ...payload, issueKinds: ['NEW', 'COPY'] }).success).toBe(false);
  });
  it('retains per-card facts in failed or unknown issue results without raw vendor messages', () => {
    const card = { chipSerial: '001aBc', validFrom: from, validUntil: until };
    const result = { kind: 'ISSUE', outcome: 'FAILED', errorCode: 'NO_CARD', cards: [card] };
    expect(DeviceCommandResultSchema.safeParse(result).success).toBe(true);
    expect(DeviceCommandResultSchema.safeParse({ ...result, outcome: 'UNKNOWN', errorCode: 'NETWORK_TIMEOUT' }).success).toBe(true);
    expect(DeviceCommandResultSchema.safeParse({ ...result, rawResponse: 'vendor body' }).success).toBe(false);
    expect(DeviceCommandResultSchema.safeParse({ ...result, outcome: 'SUCCESS' }).success).toBe(false);
  });
  it('requires exact chip identity on a successful per-card disable and permits empty failed reads', () => {
    expect(DeviceCommandResultSchema.safeParse({ kind: 'DISABLE', outcome: 'SUCCESS', errorCode: null, chipSerial: '001aBc' }).success).toBe(true);
    expect(DeviceCommandResultSchema.safeParse({ kind: 'DISABLE', outcome: 'SUCCESS', errorCode: null, chipSerial: null }).success).toBe(false);
    expect(DeviceCommandResultSchema.safeParse({ kind: 'READ', outcome: 'FAILED', errorCode: 'NO_CARD', card: null }).success).toBe(true);
    expect(DeviceCommandResultSchema.safeParse({ kind: 'READ', outcome: 'SUCCESS', errorCode: null, card: null }).success).toBe(false);
  });
});
