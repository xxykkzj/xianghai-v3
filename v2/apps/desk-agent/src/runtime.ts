import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DeviceClaimResponseSchema, DeviceResponseSchema, type DeviceCommandLease, type DeviceCommandResult } from '@hms/contracts';
import type { DeviceAdapter } from './adapter.js';
import { normalizeResult } from './adapter.js';
import { BridgeError, delay } from './safety.js';
import { BridgeStore, unknownResult } from './storage.js';
import type { BridgeTransport } from './transport.js';

export const PROGRAM_VERSION = '0.8.0';
const physicalBudgetMs = 300000;
const leaseSafetyMs = 30000;
const acknowledged = z.strictObject({ accepted: z.literal(true) });
export type SafeEvent = 'LOCAL_READY' | 'RECOVERED_UNKNOWN' | 'NETWORK_UNAVAILABLE' | 'COMMAND_STARTED' | 'COMMAND_RECORDED' | 'RESULT_ACCEPTED' | 'DEVICE_REVOKED' | 'STORAGE_FAILURE' | 'ADAPTER_PENDING' | 'STOPPED' | 'PAIRING_PENDING' | 'PAIRING_COMPLETE';
export interface RuntimeOptions { testMode?: boolean; heartbeatMs?: number; retryMs?: number; physicalTimeoutMs?: number; log?: (event: SafeEvent) => void; monotonicNow?: () => number }
export class BridgeRuntime {
  private readonly stopped = new AbortController();
  private executing: DeviceCommandLease | null = null;
  private adapterPending = false;
  private closed = false;
  private started = false;
  private readonly heartbeatMs: number;
  private readonly retryMs: number;
  private readonly physicalTimeoutMs: number;
  readonly log: (event: SafeEvent) => void;
  constructor(readonly store: BridgeStore, readonly transport: BridgeTransport | null, readonly adapter: DeviceAdapter, readonly options: RuntimeOptions = {}) {
    if (!options.testMode && (options.heartbeatMs !== undefined || options.retryMs !== undefined || options.physicalTimeoutMs !== undefined || options.monotonicNow !== undefined || adapter.label === 'NORMALIZED_SIMULATOR')) throw new BridgeError('CONFIG_INVALID');
    const credentials = store.credentials();
    if (credentials?.testMode && !options.testMode) throw new BridgeError('CONFIG_INVALID');
    this.heartbeatMs = options.heartbeatMs ?? 20000;
    this.retryMs = options.retryMs ?? 5000;
    this.physicalTimeoutMs = options.physicalTimeoutMs ?? physicalBudgetMs;
    this.log = options.log ?? (() => {});
  }
  stop(): void { this.stopped.abort(); }
  get signal(): AbortSignal { return this.stopped.signal; }
  private monotonicNow(): number { return this.options.monotonicNow?.() ?? performance.now(); }
  async run(onReady: () => void = () => {}): Promise<void> {
    if (this.started) throw new BridgeError('CONFIG_INVALID'); this.started = true;
    try {
      if (this.store.recover()) this.log('RECOVERED_UNKNOWN');
      this.log('LOCAL_READY'); onReady();
      if (!this.transport || this.store.credentials()?.state !== 'ACTIVE') {
        await new Promise<void>(resolve => { if (this.signal.aborted) resolve(); else this.signal.addEventListener('abort', () => resolve(), { once: true }); });
      } else {
        // LOCAL_READY describes only durable local state. Physical readiness is probed before the first heartbeat.
        if (this.adapter.probe) await this.probeAdapter();
        const loops = [this.heartbeatLoop(), this.workLoop()];
        try { await Promise.all(loops); }
        catch (error) { this.stop(); await Promise.allSettled(loops); throw error; }
      }
    } finally {
      this.stop();
      try { if (this.executing && !this.store.get(this.executing.id)?.result) this.store.finish(this.executing.id, unknownResult(this.executing, 'SERVICE_STOPPED')); }
      finally { this.closed = true; this.store.close(); this.log('STOPPED'); }
    }
  }
  private failure(error: unknown): void {
    if (error instanceof BridgeError && ['STORAGE_UNAVAILABLE', 'SCHEMA_UNSUPPORTED'].includes(error.code)) { this.stop(); throw error; }
    if (error instanceof BridgeError && error.code === 'REVOKED') { this.store.revoke(); this.log('DEVICE_REVOKED'); this.stop(); }
    else if (!this.signal.aborted) this.log('NETWORK_UNAVAILABLE');
  }
  private async heartbeatLoop(): Promise<void> {
    while (!this.signal.aborted) {
      const key = randomUUID();
      const body = { programVersion: PROGRAM_VERSION, adapterState: this.adapterPending ? 'UNKNOWN' as const : this.adapter.state(), executingCommandId: this.executing?.id ?? null };
      while (!this.signal.aborted) {
        try {
          const response = DeviceResponseSchema.parse(await this.transport!.request('/api/bridge/heartbeat', body, key, this.signal, 10000));
          const own = this.store.credentials();
          if (own?.state !== 'ACTIVE' || response.device.id !== own.deviceId || response.device.state !== 'ACTIVE') throw new BridgeError('REVOKED');
          break;
        } catch (error) { this.failure(error); await delay(this.retryMs, this.signal); }
      }
      await delay(this.heartbeatMs, this.signal);
    }
  }
  private async workLoop(): Promise<void> {
    let claimKey = randomUUID();
    while (!this.signal.aborted) {
      try {
        const pending = this.store.pending();
        for (const record of pending) {
          if (this.signal.aborted) break;
          if (!record.result) throw new BridgeError('STORAGE_UNAVAILABLE');
          acknowledged.parse(await this.transport!.request(`/api/bridge/commands/${record.lease.id}/result`, record.result, record.reportKey, this.signal, 10000));
          this.store.acknowledge(record.lease.id); this.log('RESULT_ACCEPTED');
        }
        if (this.signal.aborted) break;
        if (this.adapter.probe && !this.adapterPending) await this.probeAdapter();
        if (this.signal.aborted) break;
        if (this.adapter.state() !== 'READY' || this.adapterPending) { await delay(this.retryMs, this.signal); continue; }
        const claimStartedAt = this.monotonicNow();
        const raw = await this.transport!.request('/api/bridge/commands/claim', {}, claimKey, this.signal, 25000);
        const receivedAt = this.monotonicNow();
        const response = DeviceClaimResponseSchema.parse(raw);
        claimKey = randomUUID(); // Failed HTTP/validation retries retain the previous operation key.
        if (!response.command) { await delay(Math.min(250, this.retryMs), this.signal); continue; }
        const existing = this.store.get(response.command.id);
        // Both lease timestamps use the server clock. The entire local round trip is a conservative transit bound.
        const leaseDuration = Date.parse(response.command.unknownAfter) - Date.parse(response.command.claimedAt);
        const elapsed = receivedAt - claimStartedAt;
        const deadline = Number.isFinite(elapsed) && elapsed >= 0 ? receivedAt + leaseDuration - elapsed - leaseSafetyMs : NaN;
        this.store.begin(response.command); // Durable EXTRA commit always precedes an adapter call.
        if (existing) { await delay(Math.min(250, this.retryMs), this.signal); continue; } // No replay or busy loop for duplicate claims.
        await this.execute(response.command, receivedAt, deadline);
      } catch (error) {
        if (error instanceof BridgeError && ['STORAGE_UNAVAILABLE', 'SCHEMA_UNSUPPORTED'].includes(error.code)) { this.log('STORAGE_FAILURE'); this.stop(); throw error; }
        this.failure(error); await delay(this.retryMs, this.signal);
      }
    }
  }
  private async probeAdapter(): Promise<void> {
    this.adapterPending = true;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), this.physicalTimeoutMs);
    const signal = AbortSignal.any([this.signal, timeout.signal]);
    let interrupted!: () => void;
    const cancelled = new Promise<void>(resolve => { interrupted = resolve; });
    signal.addEventListener('abort', interrupted, { once: true });
    // An adapter that ignores abort still excludes every later probe and physical command until it settles.
    const actual = Promise.resolve().then(() => signal.aborted ? undefined : this.adapter.probe!(signal))
      .catch(() => { if (!this.signal.aborted) this.log('NETWORK_UNAVAILABLE'); })
      .finally(() => { this.adapterPending = false; });
    try { if (signal.aborted) interrupted(); await Promise.race([actual, cancelled]); }
    finally { clearTimeout(timer); signal.removeEventListener('abort', interrupted); }
  }
  private async execute(lease: DeviceCommandLease, receivedAt: number, deadline: number): Promise<void> {
    this.executing = lease;
    if (this.signal.aborted) { this.store.finish(lease.id, unknownResult(lease, 'SERVICE_STOPPED')); this.executing = null; return; }
    const hasPhysicalBudget = () => {
      const now = this.monotonicNow();
      return Number.isFinite(now) && Number.isFinite(deadline) && now >= receivedAt && deadline - now >= this.physicalTimeoutMs;
    };
    if (Date.parse(lease.unknownAfter) - Date.parse(lease.claimedAt) <= physicalBudgetMs || !hasPhysicalBudget()) {
      this.store.finish(lease.id, unknownResult(lease, 'NETWORK_TIMEOUT')); this.executing = null; return;
    }
    this.log('COMMAND_STARTED'); this.adapterPending = true;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), this.physicalTimeoutMs);
    const signal = AbortSignal.any([this.signal, timeout.signal]);
    let aborted = false;
    let abortListener: (() => void) | undefined;
    const interrupted = new Promise<DeviceCommandResult>(resolve => {
      abortListener = () => { aborted = true; resolve(unknownResult(lease, this.signal.aborted ? 'SERVICE_STOPPED' : 'NETWORK_TIMEOUT')); };
      if (signal.aborted) abortListener(); else signal.addEventListener('abort', abortListener, { once: true });
    });
    const actual = Promise.resolve().then(() => signal.aborted || !hasPhysicalBudget() ? unknownResult(lease, this.signal.aborted ? 'SERVICE_STOPPED' : 'NETWORK_TIMEOUT') : this.adapter.execute(lease.payload, signal)).then(raw => {
      const result = normalizeResult(lease, raw);
      if (aborted && !this.closed) this.store.observeLate(lease.id, result);
      return result;
    }, () => unknownResult(lease, signal.aborted ? (this.signal.aborted ? 'SERVICE_STOPPED' : 'NETWORK_TIMEOUT') : 'UNKNOWN')).finally(() => { this.adapterPending = false; });
    try {
      const result = await Promise.race([actual, interrupted]);
      this.store.finish(lease.id, result); this.log('COMMAND_RECORDED');
      if (this.adapterPending) this.log('ADAPTER_PENDING');
    } finally {
      clearTimeout(timer); if (abortListener) signal.removeEventListener('abort', abortListener);
      // A noncooperating adapter cannot overlap a subsequent physical operation.
      // Late known observations remain separate; an already reported terminal result is immutable.
      void actual.catch(() => { if (!this.closed) { this.log('STORAGE_FAILURE'); this.stop(); } });
      this.executing = null;
    }
  }
}
