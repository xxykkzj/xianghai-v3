import { adapterFields, validateAdapterSettings, type AdapterSettings } from './adapter-settings.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { DeviceCommandLeaseSchema, DeviceCommandResultSchema, IdSchema, PairDeviceSchema, type DeviceCommandLease, type DeviceCommandResult } from '@hms/contracts';
import { BridgeError, digest, originOnly, privateDirectory, privateFile } from './safety.js';

const APPLICATION_ID = 1213027140;
const VERSION = 1;
const configuration = { origin: z.string(), testMode: z.boolean(), ...adapterFields };
const pendingSchema = z.strictObject({ ...configuration, state: z.literal('PENDING'), operationId: IdSchema, request: PairDeviceSchema });
const activeSchema = z.strictObject({ ...configuration, state: z.literal('ACTIVE'), deviceId: IdSchema, secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
const revokedSchema = z.strictObject({ ...configuration, state: z.literal('REVOKED'), deviceId: IdSchema });
const vaultSchema = z.discriminatedUnion('state', [pendingSchema, activeSchema, revokedSchema]);
export type PairPending = z.infer<typeof pendingSchema>;
export type Credentials = z.infer<typeof activeSchema>;
export type VaultState = z.infer<typeof vaultSchema>;
export interface JournalRecord { lease: DeviceCommandLease; result: DeviceCommandResult | null; state: 'INFLIGHT' | 'RESULT' | 'ACK'; reportKey: string }
const rowSchema = z.strictObject({ id: IdSchema, lease: z.string(), result: z.string().nullable(), state: z.enum(['INFLIGHT', 'RESULT', 'ACK']), report_key: IdSchema });

function openDatabase(path: string, schema: string, kind: string): DatabaseSync {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path, { timeout: 0, allowExtension: false });
    if (process.platform !== 'win32') chmodSync(path, 0o600);
    db.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=DELETE; PRAGMA synchronous=EXTRA; PRAGMA fullfsync=ON; PRAGMA secure_delete=ON; PRAGMA trusted_schema=OFF; PRAGMA max_page_count=65536;');
    db.exec('BEGIN EXCLUSIVE');
    const id = db.prepare('PRAGMA application_id').get()?.['application_id'];
    const version = db.prepare('PRAGMA user_version').get()?.['user_version'];
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    if (id === 0 && version === 0 && tables.length === 0) {
      db.exec(`PRAGMA application_id=${APPLICATION_ID}; PRAGMA user_version=${VERSION}; CREATE TABLE sentinel (kind TEXT NOT NULL) STRICT;`);
      db.prepare('INSERT INTO sentinel(kind) VALUES (?)').run(kind);
      db.exec(schema);
    } else if (id !== APPLICATION_ID || version !== VERSION || db.prepare('SELECT kind FROM sentinel').get()?.['kind'] !== kind) {
      throw new BridgeError('SCHEMA_UNSUPPORTED');
    }
    db.exec('COMMIT'); // EXCLUSIVE mode retains the actual write lock until close/process death.
    if (db.prepare('PRAGMA synchronous').get()?.['synchronous'] !== 3 || db.prepare('PRAGMA locking_mode').get()?.['locking_mode'] !== 'exclusive' || db.prepare('PRAGMA quick_check').get()?.['quick_check'] !== 'ok') throw new BridgeError('STORAGE_UNAVAILABLE');
    return db;
  } catch (error) {
    try { db?.close(); } catch { /* No application process may execute without the journal lock. */ }
    throw error instanceof BridgeError ? error : new BridgeError('STORAGE_UNAVAILABLE');
  }
}
function storage<T>(operation: () => T): T {
  try { return operation(); }
  catch (error) { throw error instanceof BridgeError ? error : new BridgeError('STORAGE_UNAVAILABLE'); }
}
function transaction<T>(db: DatabaseSync, operation: () => T): T {
  return storage(() => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = operation(); db.exec('COMMIT'); return result; }
    catch (error) { try { db.exec('ROLLBACK'); } catch { /* Closing the store releases any failed transaction. */ } throw error; }
  });
}
export function unknownResult(lease: DeviceCommandLease, errorCode: 'UNKNOWN' | 'SERVICE_STOPPED' | 'NETWORK_TIMEOUT' | 'VENDOR_PROTOCOL_INVALID' = 'UNKNOWN'): DeviceCommandResult {
  const common = { outcome: 'UNKNOWN' as const, errorCode };
  switch (lease.payload.kind) {
    case 'ISSUE': return { kind: 'ISSUE', ...common, cards: [] };
    case 'READ': return { kind: 'READ', ...common, card: null };
    case 'DISABLE': return { kind: 'DISABLE', ...common, chipSerial: null };
    case 'CHECKOUT': return { kind: 'CHECKOUT', ...common };
  }
}
export class BridgeStore {
  private readonly journal: DatabaseSync;
  private readonly vault: DatabaseSync;
  private closed = false;
  constructor(readonly directory: string) {
    privateDirectory(directory);
    const journalDir = privateDirectory(join(directory, 'journal'));
    const vaultDir = privateDirectory(join(directory, 'credentials'));
    // Journal ownership is acquired first for both pairing and service startup.
    this.journal = openDatabase(privateFile(journalDir, 'commands.sqlite'), `
      CREATE TABLE commands (id TEXT PRIMARY KEY, lease TEXT NOT NULL, result TEXT, state TEXT NOT NULL CHECK(state IN ('INFLIGHT','RESULT','ACK')), report_key TEXT NOT NULL UNIQUE) STRICT;
      CREATE TABLE observations (command_id TEXT NOT NULL REFERENCES commands(id), result TEXT NOT NULL, digest TEXT NOT NULL UNIQUE) STRICT;
    `, 'COMMAND_JOURNAL');
    try { this.vault = openDatabase(privateFile(vaultDir, 'vault.sqlite'), 'CREATE TABLE vault (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL) STRICT;', 'CREDENTIAL_VAULT'); }
    catch (error) { this.journal.close(); throw error; }
  }
  close(): void { if (!this.closed) { this.closed = true; try { this.vault.close(); } finally { this.journal.close(); } } }
  private decode(row: unknown): JournalRecord {
    const value = rowSchema.parse(row);
    const lease = DeviceCommandLeaseSchema.parse(JSON.parse(value.lease));
    const result = value.result === null ? null : DeviceCommandResultSchema.parse(JSON.parse(value.result));
    if (lease.id !== value.id || (value.state === 'INFLIGHT') !== (result === null)) throw new BridgeError('STORAGE_UNAVAILABLE');
    return { lease, result, state: value.state, reportKey: value.report_key };
  }
  get(id: string): JournalRecord | null {
    return storage(() => {
      const row = this.journal.prepare('SELECT * FROM commands WHERE id=?').get(IdSchema.parse(id));
      return row ? this.decode(row) : null;
    });
  }
  begin(lease: DeviceCommandLease): JournalRecord {
    const checked = DeviceCommandLeaseSchema.parse(lease);
    const existing = this.get(checked.id);
    if (existing) {
      if (digest(existing.lease) !== digest(checked)) throw new BridgeError('PROTOCOL_INVALID');
      return existing;
    }
    transaction(this.journal, () => this.journal.prepare("INSERT INTO commands VALUES (?, ?, NULL, 'INFLIGHT', ?)").run(checked.id, JSON.stringify(checked), randomUUID()));
    return this.get(checked.id)!;
  }
  finish(id: string, result: DeviceCommandResult): void {
    const checked = DeviceCommandResultSchema.parse(result);
    transaction(this.journal, () => {
      const prior = this.get(id);
      if (!prior || checked.kind !== prior.lease.payload.kind) throw new BridgeError('PROTOCOL_INVALID');
      if (prior.result) { if (digest(prior.result) !== digest(checked)) throw new BridgeError('PROTOCOL_INVALID'); return; }
      this.journal.prepare("UPDATE commands SET result=?, state='RESULT' WHERE id=? AND state='INFLIGHT'").run(JSON.stringify(checked), id);
    });
  }
  acknowledge(id: string): void { transaction(this.journal, () => { this.journal.prepare("UPDATE commands SET state='ACK' WHERE id=? AND state='RESULT'").run(IdSchema.parse(id)); }); }
  pending(): JournalRecord[] { return storage(() => this.journal.prepare("SELECT * FROM commands WHERE state!='ACK' ORDER BY rowid LIMIT 100").all().map(row => this.decode(row))); }
  recover(): number {
    const incomplete = storage(() => this.journal.prepare("SELECT * FROM commands WHERE state='INFLIGHT'").all().map(row => this.decode(row)));
    transaction(this.journal, () => {
      for (const record of incomplete) this.journal.prepare("UPDATE commands SET result=?,state='RESULT' WHERE id=?").run(JSON.stringify(unknownResult(record.lease)), record.lease.id);
    });
    return incomplete.length;
  }
  observeLate(id: string, result: DeviceCommandResult): void {
    if (this.closed) return;
    const checked = DeviceCommandResultSchema.parse(result);
    transaction(this.journal, () => this.journal.prepare('INSERT OR IGNORE INTO observations VALUES (?, ?, ?)').run(id, JSON.stringify(checked), digest({ id, result: checked })));
  }
  credentials(): VaultState | null {
    return storage(() => {
    const row = this.vault.prepare('SELECT value FROM vault WHERE id=1').get();
    if (!row) return null;
    if (typeof row['value'] !== 'string') throw new BridgeError('STORAGE_UNAVAILABLE');
    const value = vaultSchema.parse(JSON.parse(row['value']));
    if (value.origin !== originOnly(value.origin, value.testMode) || (value.adapter === 'SIMULATOR' && !value.testMode)) throw new BridgeError('CONFIG_INVALID');
    validateAdapterSettings(value,value.testMode);return value;
    });
  }
  private saveVault(value: VaultState): void {
    transaction(this.vault, () => this.vault.prepare('INSERT INTO vault(id,value) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(JSON.stringify(vaultSchema.parse(value))));
  }
  beginPair(input: { origin: string; pairingCode: string; testMode: boolean } & AdapterSettings, programVersion: string): PairPending {
    const origin = originOnly(input.origin, input.testMode);
    validateAdapterSettings(input,input.testMode);
    const prior = this.credentials();
    if (prior) {
      if (prior.state !== 'PENDING' || prior.origin !== origin || prior.request.pairingCode !== input.pairingCode || prior.adapter !== input.adapter || prior.belineTimeZone !== input.belineTimeZone || prior.testMode !== input.testMode) throw new BridgeError('PAIRING_EXISTS');
      return prior;
    }
    if (this.pending().length) throw new BridgeError('PAIRING_EXISTS');
    const value: PairPending = { state: 'PENDING', origin, testMode: input.testMode, adapter: input.adapter, ...(input.belineTimeZone?{belineTimeZone:input.belineTimeZone}:{}), operationId: randomUUID(), request: PairDeviceSchema.parse({ pairingCode: input.pairingCode, clientSecret: randomBytes(32).toString('base64url'), programVersion }) };
    this.saveVault(value); return value;
  }
  completePair(deviceId: string): Credentials {
    const prior = this.credentials(); if (prior?.state !== 'PENDING') throw new BridgeError('PROTOCOL_INVALID');
    const active: Credentials = { state: 'ACTIVE', origin: prior.origin, testMode: prior.testMode, adapter: prior.adapter, ...(prior.belineTimeZone?{belineTimeZone:prior.belineTimeZone}:{}), deviceId: IdSchema.parse(deviceId), secret: prior.request.clientSecret };
    this.saveVault(active); return active;
  }
  revoke(): void {
    const prior = this.credentials();
    if (prior?.state === 'ACTIVE') this.saveVault({ state: 'REVOKED', origin: prior.origin, testMode: prior.testMode, adapter: prior.adapter, ...(prior.belineTimeZone?{belineTimeZone:prior.belineTimeZone}:{}), deviceId: prior.deviceId });
  }
}
