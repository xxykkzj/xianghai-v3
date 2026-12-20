import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DeviceCommandLease, DeviceCommandResult } from '@hms/contracts';
import { BridgeStore } from '../src/storage.js';
export const directory = () => mkdtempSync(join(realpathSync(tmpdir()), 'hms-bridge-'));
export function lease(kind: 'ISSUE' | 'READ' = 'ISSUE'): DeviceCommandLease {
  return { id: randomUUID(), claimedAt: new Date().toISOString(), unknownAfter: new Date(Date.now() + 360000).toISOString(),
    payload: kind === 'READ' ? { kind } : { kind, lockCode: 'SYNTHETIC-101', amount: 2, issueKind: 'NEW', validFrom: '2099-01-01T00:00:00Z', validUntil: '2099-01-02T00:00:00Z' } };
}
export function result(): DeviceCommandResult { return { kind: 'ISSUE', outcome: 'FAILED', errorCode: 'ENCODER_OFFLINE', cards: [{ chipSerial: 'SYNTHETIC-CARD', validFrom: '2099-01-01T00:00:00Z', validUntil: '2099-01-02T00:00:00Z' }] }; }
export function activate(store: BridgeStore, adapter: 'SIMULATOR' | 'DISABLED' = 'SIMULATOR') {
  store.beginPair({ origin: 'https://bridge.invalid', pairingCode: 's'.repeat(43), adapter, testMode: true }, '0.8.0');
  return store.completePair(randomUUID());
}
export function device(id: string) { return { id, deskId: randomUUID(), version: 1, state: 'ACTIVE', programVersion: '0.8.1', lastSeenAt: null, online: false, adapterState: 'READY', createdAt: '2026-10-03T00:00:00Z', revokedAt: null }; }
export function gate<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
