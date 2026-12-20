import { afterEach, expect, it } from 'vitest';
import { readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BridgeStore, unknownResult } from '../src/storage.js';
import { safeLogger } from '../src/logging.js';
import { directory, lease, result } from './helpers.js';
const directories: string[] = [];
const dir = () => { const value = directory(); directories.push(value); return value; };
afterEach(() => { for (const value of directories.splice(0)) rmSync(value, { recursive: true, force: true }); });
it('DEV-05: durable partial result and its report key survive restart without allowing physical replay or contradictory result', () => {
  const path = dir(), command = lease(); let store = new BridgeStore(path);
  const original = store.begin(command); store.finish(command.id, result()); store.close();
  store = new BridgeStore(path);
  try { expect(store.get(command.id)).toMatchObject({ state: 'RESULT', reportKey: original.reportKey, result: result() });
    expect(store.begin(command).result).toEqual(result()); expect(() => store.finish(command.id, unknownResult(command))).toThrow('PROTOCOL_INVALID');
    store.acknowledge(command.id); expect(store.pending()).toEqual([]); expect(store.begin(command).state).toBe('ACK');
  } finally { store.close(); }
});
it('DEV-05: restart makes unfinished durable commands UNKNOWN with unchanged report key', () => {
  const path = dir(), command = lease(); let store = new BridgeStore(path); const key = store.begin(command).reportKey; store.close();
  store = new BridgeStore(path);
  try { expect(store.recover()).toBe(1); expect(store.recover()).toBe(0); expect(store.get(command.id)).toMatchObject({ reportKey: key, result: unknownResult(command), state: 'RESULT' }); } finally { store.close(); }
});
it('DEV-02: pairing intent persists its secret and key before HTTP; success removes pairing code and revocation removes secret', () => {
  const path = dir(), input = { origin: 'https://bridge.invalid', pairingCode: 'a'.repeat(43), testMode: false, adapter: 'DISABLED' as const };
  let store = new BridgeStore(path); const pending = store.beginPair(input, '0.8.0'); store.close(); store = new BridgeStore(path);
  try { expect(store.beginPair(input, '0.8.1')).toEqual(pending); expect(() => store.beginPair({ ...input, pairingCode: 'b'.repeat(43) }, '0.8.0')).toThrow('PAIRING_EXISTS');
    const active = store.completePair(lease().id); expect(active.secret).toBe(pending.request.clientSecret); expect(JSON.stringify(store.credentials())).not.toContain(input.pairingCode);
    expect(() => store.beginPair(input, '0.8.0')).toThrow('PAIRING_EXISTS'); store.revoke(); expect(JSON.stringify(store.credentials())).not.toContain(active.secret);
  } finally { store.close(); }
  expect(readFileSync(join(path, 'credentials/vault.sqlite')).includes(Buffer.from(pending.request.clientSecret))).toBe(false);
});
it('DEV-05: unsupported schema refuses startup and preserves unknown command data', () => {
  const path = dir(), command = lease(); const store = new BridgeStore(path); store.begin(command); store.close();
  const filename = join(path, 'journal/commands.sqlite'), db = new DatabaseSync(filename); db.exec('PRAGMA user_version=99'); db.close();
  expect(() => new BridgeStore(path)).toThrow('SCHEMA_UNSUPPORTED'); const check = new DatabaseSync(filename);
  try { expect(check.prepare('SELECT state FROM commands WHERE id=?').get(command.id)?.['state']).toBe('INFLIGHT'); expect(check.prepare('PRAGMA user_version').get()?.['user_version']).toBe(99); } finally { check.close(); }
});
it('DEV-06: log uses a fixed vocabulary, survives reopening, and refuses link targets', () => {
  const path = dir(); safeLogger(path)('LOCAL_READY'); safeLogger(path)('STOPPED');
  const lines = readFileSync(join(path, 'logs/bridge-events.jsonl'), 'utf8').trim().split('\n').map(value => JSON.parse(value) as { event: string });
  expect(lines.map(value => value.event)).toEqual(['LOCAL_READY', 'STOPPED']); expect(() => safeLogger(path)('SYNTHETIC_SECRET' as never)).toThrow('PROTOCOL_INVALID');
  const other = dir(); symlinkSync(other, join(path, 'linked'), process.platform === 'win32' ? 'junction' : 'dir'); expect(() => new BridgeStore(join(path, 'linked'))).toThrow('CONFIG_INVALID');
});
