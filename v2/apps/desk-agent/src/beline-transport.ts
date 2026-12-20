import { BridgeError } from './safety.js';

export type BelineOperation = 'ISSUE' | 'READ' | 'DISABLE' | 'CHECKOUT';
export interface UninterpretedBelineReply { kind: 'UNINTERPRETED'; httpStatus: number; envelope: { code: number; message: string; detail?: unknown; data?: unknown } }
const paths = {
  ISSUE: '/lock/api/hotel/key/issue', READ: '/lock/api/hotel/key/check',
  DISABLE: '/lock/api/hotel/key/disable', CHECKOUT: '/lock/api/hotel/checkout',
} as const;
const origin = 'http://127.0.0.1:18884/betech';
const deadlineMs = 300000, requestLimit = 128 * 1024, responseLimit = 256 * 1024;
function cancel(response: Response): void { void response.body?.cancel().catch(() => {}); }
function parseEnvelope(bytes: Uint8Array, httpStatus: number): UninterpretedBelineReply {
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown; }
  catch { throw new BridgeError('PROTOCOL_INVALID'); }
  if (typeof value !== 'object' || value === null || Array.isArray(value) ||
      !('code' in value) || typeof value.code !== 'number' || !Number.isSafeInteger(value.code) || value.code < 0 || !('message' in value) || typeof value.message !== 'string') throw new BridgeError('PROTOCOL_INVALID');
  // These are only the documented outer fields. Neither zero nor a nonzero code
  // proves a normalized outcome; detail may contain partial physical observations.
  return { kind: 'UNINTERPRETED', httpStatus, envelope: { code: value.code, message: value.message, ...(Object.hasOwn(value, 'detail') ? { detail: (value as Record<string, unknown>)['detail'] } : {}), ...(Object.hasOwn(value, 'data') ? { data: (value as Record<string, unknown>)['data'] } : {}) } };
}
/** Fixed loopback transport; vendor details are not decoded or logged. */
export class BelineHttpTransport {
  constructor(private readonly fetcher: typeof fetch) {}
  async request(operation: BelineOperation, fields: Readonly<Record<string, string>>, signal: AbortSignal): Promise<UninterpretedBelineReply> {
    if (signal.aborted) throw new BridgeError('STOPPED');
    if (!Object.hasOwn(paths, operation)) throw new BridgeError('CONFIG_INVALID');
    if (typeof fields !== 'object' || fields === null || Array.isArray(fields) || Object.values(fields).some(value => typeof value !== 'string')) throw new BridgeError('PROTOCOL_INVALID');
    const body = new URLSearchParams(fields).toString();
    if (Buffer.byteLength(body) > requestLimit) throw new BridgeError('PROTOCOL_INVALID');
    const deadline = new AbortController(), combined = AbortSignal.any([signal, deadline.signal]);
    const timer = setTimeout(() => deadline.abort(), deadlineMs);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const abortRead = () => { void reader?.cancel().catch(() => {}); };
    try {
      // One invocation only: a network failure says nothing about physical execution.
      const response = await this.fetcher(origin + paths[operation], {
        method: 'POST', redirect: 'error', credentials: 'omit',
        headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: combined,
      });
      if (combined.aborted) { cancel(response); throw new BridgeError('STOPPED'); }
      if (response.status >= 300 && response.status < 400) { cancel(response); throw new BridgeError('HTTP_REJECTED', response.status); }
      const length = response.headers.get('content-length');
      if (length !== null && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)) || Number(length) > responseLimit)) { cancel(response); throw new BridgeError('PROTOCOL_INVALID'); }
      reader = response.body?.getReader(); if (!reader) throw new BridgeError('PROTOCOL_INVALID');
      combined.addEventListener('abort', abortRead, { once: true });
      const chunks: Uint8Array[] = []; let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (combined.aborted) throw new BridgeError('STOPPED');
        if (done) break;
        size += value.byteLength;
        if (size > responseLimit) { abortRead(); throw new BridgeError('PROTOCOL_INVALID'); }
        chunks.push(value);
      }
      try { return parseEnvelope(Buffer.concat(chunks), response.status); }
      catch (error) {
        // HTTP status alone cannot erase a valid partial physical observation.
        // An invalid error body still yields only a fixed, safe transport error.
        if (!response.ok) throw new BridgeError('HTTP_REJECTED', response.status);
        throw error;
      }
    } catch (error) {
      if (signal.aborted) throw new BridgeError('STOPPED');
      if (deadline.signal.aborted) throw new BridgeError('TRANSPORT_TIMEOUT');
      if (error instanceof BridgeError) throw error;
      throw new BridgeError('TRANSPORT_FAILED');
    } finally {
      clearTimeout(timer); combined.removeEventListener('abort', abortRead); reader?.releaseLock();
    }
  }
}
