import { IdSchema, PairDeviceResponseSchema, type DeviceCommandResult, type DeviceHeartbeat } from '@hms/contracts';
import type { z } from 'zod';
import { BridgeError, originOnly } from './safety.js';
import type { Credentials, PairPending } from './storage.js';

export interface BridgeTransport {
  request(path: string, body: unknown, key: string, signal: AbortSignal, timeoutMs: number): Promise<unknown>;
}
const routes = /^\/api\/bridge\/(pair|heartbeat|commands\/claim|commands\/[0-9a-f-]{36}\/result)$/i;
export class HttpBridgeTransport implements BridgeTransport {
  private readonly origin: string;
  constructor(origin: string, testMode: boolean, private readonly credential: Credentials | null = null) { this.origin = originOnly(origin, testMode); }
  async request(path: string, body: unknown, key: string, signal: AbortSignal, timeoutMs: number): Promise<unknown> {
    if (!routes.test(path)) throw new BridgeError('CONFIG_INVALID');
    const idempotencyKey = IdSchema.parse(key);
    if (path !== '/api/bridge/pair' && !this.credential) throw new BridgeError('CONFIG_INVALID');
    const encoded = JSON.stringify(body);
    if (Buffer.byteLength(encoded) > 128 * 1024) throw new BridgeError('PROTOCOL_INVALID');
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetch(this.origin + path, {
        method: 'POST', redirect: 'error', credentials: 'omit',
        headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey,
          ...(this.credential ? { authorization: `Device ${this.credential.deviceId}.${this.credential.secret}` } : {}) },
        body: encoded, signal: AbortSignal.any([signal, timeout]),
      });
      if (this.credential && [401, 403].includes(response.status)) { await response.body?.cancel(); throw new BridgeError('REVOKED'); }
      if (!response.ok) { await response.body?.cancel(); throw new BridgeError('HTTP_REJECTED', response.status); }
      if (!response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) { await response.body?.cancel(); throw new BridgeError('PROTOCOL_INVALID'); }
      const limit = 256 * 1024;
      const length = Number(response.headers.get('content-length'));
      if (!Number.isFinite(length) || length < 0 || length > limit) { await response.body?.cancel(); throw new BridgeError('PROTOCOL_INVALID'); }
      const reader = response.body?.getReader(); if (!reader) throw new BridgeError('PROTOCOL_INVALID');
      const chunks: Uint8Array[] = []; let size = 0;
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        size += value.byteLength;
        if (size > limit) { await reader.cancel(); throw new BridgeError('PROTOCOL_INVALID'); }
        chunks.push(value);
      }
      try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown; } catch { throw new BridgeError('PROTOCOL_INVALID'); }
    } catch (error) {
      if (error instanceof BridgeError) throw error;
      throw new BridgeError(signal.aborted ? 'STOPPED' : timeout.aborted ? 'TRANSPORT_TIMEOUT' : 'TRANSPORT_FAILED');
    }
  }
}
export async function pairPending(pending: PairPending, transport: BridgeTransport, signal: AbortSignal): Promise<z.infer<typeof PairDeviceResponseSchema>> {
  return PairDeviceResponseSchema.parse(await transport.request('/api/bridge/pair', pending.request, pending.operationId, signal, 10000));
}
export type BridgeOutgoing = DeviceHeartbeat | DeviceCommandResult;
