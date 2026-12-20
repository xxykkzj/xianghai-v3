import { afterEach, expect, it, vi } from 'vitest';
import { rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type { DeviceCommandResult } from '@hms/contracts';
import { disabledAdapter, normalizedSimulator, normalizeResult } from '../src/adapter.js';
import { BridgeRuntime } from '../src/runtime.js';
import { BridgeStore } from '../src/storage.js';
import { BridgeError } from '../src/safety.js';
import type { BridgeTransport } from '../src/transport.js';
import { activate, device, directory, gate, lease, result } from './helpers.js';
const directories: string[] = [];
const setup = () => { const path = directory(); directories.push(path); const store = new BridgeStore(path); const credential = activate(store); return { path, store, credential }; };
it('KEY-08: the simulator refuses a missing or different card without disabling the card on the encoder', async () => {
  const adapter = normalizedSimulator(true), signal = new AbortController().signal;
  const disable = (chipSerial: string) => adapter.execute({ kind: 'DISABLE', chipSerial }, signal);
  const mismatch = { kind: 'DISABLE', outcome: 'FAILED', errorCode: 'CARD_MISMATCH', chipSerial: null };
  expect(await disable('SYNTHETIC-A')).toEqual({ ...mismatch, errorCode: 'NO_CARD' });
  const issued = await adapter.execute(lease().payload, signal) as Extract<DeviceCommandResult, { kind: 'ISSUE' }>;
  const chipSerial = issued.cards.at(-1)!.chipSerial;
  expect(await disable('SYNTHETIC-A')).toEqual(mismatch);
  expect(await disable(chipSerial)).toEqual({ kind: 'DISABLE', outcome: 'SUCCESS', errorCode: null, chipSerial });
  expect(await disable(chipSerial)).toEqual({ ...mismatch, errorCode: 'NO_CARD' });
});
it('KEY-08: a read interrupted before disable never authorizes the write', async () => {
  const stop = new AbortController(), operations: string[] = [];
  const adapter = normalizedSimulator(true, async payload => {
    operations.push(payload.kind);
    stop.abort();
    return { kind: 'READ', outcome: 'SUCCESS', errorCode: null, card: {
      chipSerial: 'SYNTHETIC-A', lockCode: 'A', validFrom: '2099-01-01T00:00:00Z', validUntil: '2099-01-02T00:00:00Z',
    } };
  });
  expect(await adapter.execute({ kind: 'DISABLE', chipSerial: 'SYNTHETIC-A' }, stop.signal)).toMatchObject({ outcome: 'FAILED', errorCode: 'SERVICE_STOPPED' });
  expect(operations).toEqual(['READ']);
});
it.each(['ENCODER_OFFLINE','NETWORK_TIMEOUT','SERVICE_STOPPED','VENDOR_PROTOCOL_INVALID'] as const)('KEY-08: a failed pre-read preserves %s and never sends DISABLE', async errorCode => {
  const operations: string[] = [];
  const adapter = normalizedSimulator(true, async payload => {
    operations.push(payload.kind);
    return { kind: 'READ', outcome: 'UNKNOWN', errorCode, card: null };
  });
  expect(await adapter.execute({ kind: 'DISABLE', chipSerial: 'SYNTHETIC-A' }, new AbortController().signal))
    .toEqual({ kind: 'DISABLE', outcome: 'FAILED', errorCode, chipSerial: null });
  expect(operations).toEqual(['READ']);
});
afterEach(() => { for (const value of directories.splice(0)) rmSync(value, { recursive: true, force: true }); });
it('DEV-04 DEV-05 KEY-04: partial success persists before send, retries exact report body/key and does not physically repeat a duplicate claim', async () => {
  const { store, path, credential } = setup(), command = lease(), reports: { key: string; body: unknown }[] = []; let claims = 0;
  const adapter = normalizedSimulator(true, async () => { expect(store.get(command.id)?.state).toBe('INFLIGHT'); return result(); });
  vi.spyOn(adapter, 'execute');
  const transport: BridgeTransport = { request: async (route, body, key) => {
    if (route.endsWith('heartbeat')) return { device: device(credential.deviceId) };
    if (route.endsWith('claim')) { if (++claims > 2) { runtime.stop(); return { command: null }; } return { command }; }
    expect(store.get(command.id)?.result).toEqual(result()); reports.push({ key, body: structuredClone(body) });
    if (reports.length === 1) throw new BridgeError('TRANSPORT_FAILED'); return { accepted: true };
  } };
  const runtime: BridgeRuntime = new BridgeRuntime(store, transport, adapter, { testMode: true, retryMs: 1 }); await runtime.run();
  expect(adapter.execute).toHaveBeenCalledTimes(1); expect(reports).toHaveLength(2); expect(reports[0]).toEqual(reports[1]);
  const reopened = new BridgeStore(path); try { expect(reopened.get(command.id)?.state).toBe('ACK'); } finally { reopened.close(); }
});
it('DEV-04 DEV-05: independent heartbeat progresses during physical work and STOP records UNKNOWN without reporting success', async () => {
  const { store, path, credential } = setup(), command = lease(), entered = gate<void>(); let beats = 0, reports = 0;
  const adapter = normalizedSimulator(true, async () => { entered.resolve(); return new Promise(() => {}); });
  const transport: BridgeTransport = { request: async route => route.endsWith('heartbeat') ? (++beats, { device: device(credential.deviceId) }) : route.endsWith('claim') ? { command } : (++reports, { accepted: true }) };
  const runtime = new BridgeRuntime(store, transport, adapter, { testMode: true, heartbeatMs: 5, retryMs: 1 }); const run = runtime.run();
  try { await entered.promise; await expect.poll(() => beats).toBeGreaterThanOrEqual(2); } finally { runtime.stop(); await run; }
  expect(reports).toBe(0); const reopened = new BridgeStore(path); try { expect(reopened.get(command.id)?.result).toMatchObject({ outcome: 'UNKNOWN', errorCode: 'SERVICE_STOPPED' }); } finally { reopened.close(); }
});
it('DEV-05: restart reports UNKNOWN from the journal without executing the adapter', async () => {
  const { store, path } = setup(), command = lease(); store.begin(command); store.close(); const reopened = new BridgeStore(path), credential = reopened.credentials();
  const adapter = normalizedSimulator(true), bodies: unknown[] = [];
  vi.spyOn(adapter, 'execute');
  const transport: BridgeTransport = { request: async (route, body) => { if (route.endsWith('heartbeat')) return { device: device(credential!.state === 'ACTIVE' ? credential!.deviceId : '') }; if (route.endsWith('claim')) { runtime.stop(); return { command: null }; } bodies.push(body); return { accepted: true }; } };
  const runtime: BridgeRuntime = new BridgeRuntime(reopened, transport, adapter, { testMode: true, retryMs: 1 }); await runtime.run(); expect(adapter.execute).not.toHaveBeenCalled(); expect(bodies).toEqual([{ kind: 'ISSUE', outcome: 'UNKNOWN', errorCode: 'UNKNOWN', cards: [] }]);
});
it('DEV-05: timed-out physical work cannot overlap a second command, and a late known card stays separate from immutable UNKNOWN', async () => {
  const { store, path, credential } = setup(), command = lease(), physical = gate<unknown>(), reported = gate<void>(); let claims = 0;
  const transport: BridgeTransport = { request: async route => { if (route.endsWith('heartbeat')) return { device: device(credential.deviceId) }; if (route.endsWith('claim')) { claims++; return { command }; } reported.resolve(); return { accepted: true }; } };
  const runtime = new BridgeRuntime(store, transport, normalizedSimulator(true, async () => physical.promise), { testMode: true, retryMs: 1, physicalTimeoutMs: 15 }); const run = runtime.run();
  try { await reported.promise; expect(claims).toBe(1); expect(store.get(command.id)?.result).toMatchObject({ outcome: 'UNKNOWN', errorCode: 'NETWORK_TIMEOUT' }); physical.resolve(result()); await expect.poll(() => claims).toBeGreaterThan(1); } finally { runtime.stop(); await run; }
  const reopened = new BridgeStore(path); try { expect(reopened.get(command.id)?.result).toMatchObject({ outcome: 'UNKNOWN' }); } finally { reopened.close(); }
  const db = new DatabaseSync(join(path, 'journal/commands.sqlite')); try { expect(db.prepare('SELECT COUNT(*) AS count FROM observations').get()?.['count']).toBe(1); } finally { db.close(); }
});
it('DEV-02: revoked heartbeat clears credential and stops claims; disabled production adapter never claims', async () => {
  const { store, path } = setup(); let claims = 0;
  const runtime = new BridgeRuntime(store, { request: async route => { if (route.endsWith('claim')) claims++; throw new BridgeError('REVOKED'); } }, disabledAdapter, { testMode: true, retryMs: 1 }); await runtime.run(); expect(claims).toBe(0);
  const reopened = new BridgeStore(path); try { expect(reopened.credentials()?.state).toBe('REVOKED'); } finally { reopened.close(); }
});
it('DEV-05: command lease too near server UNKNOWN is journaled but never sent to a physical adapter', async () => {
  const { store, credential } = setup(), command = lease(); command.unknownAfter = new Date(Date.now() + 1000).toISOString(); const adapter = normalizedSimulator(true); let sent = false;
  vi.spyOn(adapter, 'execute');
  const runtime: BridgeRuntime = new BridgeRuntime(store, { request: async (route, body) => { if (route.endsWith('heartbeat')) return { device: device(credential.deviceId) }; if (route.endsWith('claim')) { if (sent) { runtime.stop(); return { command: null }; } return { command }; } expect(body).toMatchObject({ outcome: 'UNKNOWN' }); sent = true; return { accepted: true }; } }, adapter, { testMode: true, retryMs: 1 }); await runtime.run(); expect(adapter.execute).not.toHaveBeenCalled();
});
it('KEY-04: normalized partial cards are retained; contradictory complete success and wrong card identity become UNKNOWN', () => {
  const command = lease(); expect(normalizeResult(command, result())).toEqual(result());
  expect(normalizeResult(command, { ...result(), outcome: 'SUCCESS', errorCode: null })).toMatchObject({ outcome: 'UNKNOWN', cards: (result() as Extract<DeviceCommandResult, { kind: 'ISSUE' }>).cards });
  expect(normalizeResult(command, { unsafeVendorDetail: 'SYNTHETIC' })).toMatchObject({ outcome: 'UNKNOWN', errorCode: 'VENDOR_PROTOCOL_INVALID' });
  const disable = { ...command, payload: { kind: 'DISABLE' as const, chipSerial: 'SYNTHETIC-A' } };
  expect(normalizeResult(disable, { kind: 'DISABLE', outcome: 'SUCCESS', errorCode: null, chipSerial: 'SYNTHETIC-B' })).toMatchObject({ outcome: 'UNKNOWN', errorCode: 'CARD_MISMATCH' });
});
it('DEV-05: lost claim response reuses the same key; missing production adapter never claims despite healthy heartbeat', async () => {
  const { store, credential } = setup(); const keys: string[] = [];
  const transport: BridgeTransport = { request: async (route, _body, key) => {
    if (route.endsWith('heartbeat')) return { device: device(credential.deviceId) };
    keys.push(key); if (keys.length === 1) throw new BridgeError('TRANSPORT_FAILED'); runtime.stop(); return { command: null };
  } };
  const runtime: BridgeRuntime = new BridgeRuntime(store, transport, normalizedSimulator(true), { testMode: true, retryMs: 1 }); await runtime.run(); expect(keys).toHaveLength(2); expect(keys[0]).toBe(keys[1]);
  const second = setup(); let beats = 0, claims = 0;
  const off: BridgeRuntime = new BridgeRuntime(second.store, { request: async (route, body) => { if (route.endsWith('heartbeat')) { expect(body).toMatchObject({ adapterState: 'OFFLINE' }); if (++beats === 2) off.stop(); return { device: device(second.credential.deviceId) }; } claims++; return { command: null }; } }, disabledAdapter, { testMode: true, heartbeatMs: 2, retryMs: 1 }); await off.run(); expect(beats).toBe(2); expect(claims).toBe(0);
});
it('DEV-05: a durable-storage failure closes both loops and never executes a physical adapter', async () => {
  const { store, credential } = setup(); const adapter = normalizedSimulator(true);
  vi.spyOn(adapter, 'execute');
  vi.spyOn(store, 'pending').mockImplementation(() => { throw new BridgeError('STORAGE_UNAVAILABLE'); });
  const runtime = new BridgeRuntime(store, { request: async () => ({ device: device(credential.deviceId) }) }, adapter, { testMode: true, heartbeatMs: 1 });
  await expect(runtime.run()).rejects.toThrow('STORAGE_UNAVAILABLE'); expect(runtime.signal.aborted).toBe(true); expect(adapter.execute).not.toHaveBeenCalled();
});
