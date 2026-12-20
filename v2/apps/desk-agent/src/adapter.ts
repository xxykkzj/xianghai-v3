import { randomUUID } from 'node:crypto';
import { DeviceCommandPayloadSchema, DeviceCommandResultSchema, type DeviceCommandLease, type DeviceCommandPayload, type DeviceCommandResult } from '@hms/contracts';
import { BridgeError } from './safety.js';
import { unknownResult } from './storage.js';

export interface DeviceAdapter {
  readonly label: 'DISABLED' | 'NORMALIZED_SIMULATOR' | 'BELINE';
  probe?(signal: AbortSignal): Promise<void>;
  state(): 'READY' | 'OFFLINE' | 'ERROR' | 'UNKNOWN';
  execute(payload: DeviceCommandPayload, signal: AbortSignal): Promise<unknown>;
}
export const disabledAdapter: DeviceAdapter = {
  label: 'DISABLED', state: () => 'OFFLINE',
  execute: async () => { throw new BridgeError('CONFIG_INVALID'); },
};
export function withDisableCheck<T>(send: (payload: DeviceCommandPayload, signal: AbortSignal) => Promise<T>) {
  return async (input: DeviceCommandPayload, signal: AbortSignal): Promise<T | DeviceCommandResult> => {
    const parsed = DeviceCommandPayloadSchema.safeParse(input);
    if (!parsed.success) throw new BridgeError('PROTOCOL_INVALID');
    const payload = parsed.data;
    if (payload.kind === 'DISABLE') {
      // The encoder acts on whichever card is present. A probe or a previous READ cannot authorize this write.
      const failed = (errorCode: NonNullable<DeviceCommandResult['errorCode']>) =>
        ({ kind: 'DISABLE', outcome: 'FAILED', errorCode, chipSerial: null } as const);
      if (signal.aborted) return failed('SERVICE_STOPPED');
      try {
        const read = DeviceCommandResultSchema.parse(await send({ kind: 'READ' }, signal));
        if (signal.aborted) return failed('SERVICE_STOPPED');
        if (read.kind !== 'READ') return failed('VENDOR_PROTOCOL_INVALID');
        if (read.outcome !== 'SUCCESS') {
          if (read.errorCode === 'UNKNOWN' || (read.errorCode === 'VENDOR_PROTOCOL_INVALID' && read.observations?.length)) return failed('CARD_MISMATCH');
          return failed(read.errorCode ?? 'VENDOR_PROTOCOL_INVALID');
        }
        if (read.card?.chipSerial !== payload.chipSerial) return failed('CARD_MISMATCH');
      } catch (error) {
        if (signal.aborted || (error instanceof BridgeError && error.code === 'STOPPED')) return failed('SERVICE_STOPPED');
        if (error instanceof BridgeError && error.code === 'TRANSPORT_TIMEOUT') return failed('NETWORK_TIMEOUT');
        return failed('VENDOR_PROTOCOL_INVALID');
      }
    }
    return send(payload, signal);
  };
}
/** Internal normalized contract only. It does not emulate/claim a Beline wire format. */
export function normalizedSimulator(testMode: boolean, script?: (payload: DeviceCommandPayload, signal: AbortSignal) => Promise<unknown>): DeviceAdapter {
  if (!testMode) throw new BridgeError('CONFIG_INVALID');
  let card: Extract<DeviceCommandResult, { kind: 'READ' }>['card'] = null;
  return {
    label: 'NORMALIZED_SIMULATOR', state: () => 'READY',
    execute: withDisableCheck(script ?? (async (payload, signal): Promise<DeviceCommandResult> => {
      if (signal.aborted) throw new BridgeError('STOPPED');
      switch (payload.kind) {
        case 'ISSUE': {
          const cards = Array.from({ length: payload.amount }, () => ({ chipSerial: `SYNTHETIC-${randomUUID()}`, validFrom: payload.validFrom, validUntil: payload.validUntil }));
          card = { ...cards.at(-1)!, lockCode: payload.lockCode };
          return { kind: 'ISSUE', outcome: 'SUCCESS', errorCode: null, cards };
        }
        case 'READ': return card ? { kind: 'READ', outcome: 'SUCCESS', errorCode: null, card } : { kind: 'READ', outcome: 'FAILED', errorCode: 'NO_CARD', card: null };
        case 'DISABLE': {
          if (card?.chipSerial !== payload.chipSerial) return { kind: 'DISABLE', outcome: 'FAILED', errorCode: 'CARD_MISMATCH', chipSerial: null };
          const { chipSerial } = card;
          card = null;
          return { kind: 'DISABLE', outcome: 'SUCCESS', errorCode: null, chipSerial };
        }
        case 'CHECKOUT': return { kind: 'CHECKOUT', outcome: 'SUCCESS', errorCode: null };
      }
    })),
  };
}
export function normalizeResult(lease: DeviceCommandLease, raw: unknown): DeviceCommandResult {
  const parsed = DeviceCommandResultSchema.safeParse(raw);
  if (!parsed.success) {
    const fallback = unknownResult(lease, 'VENDOR_PROTOCOL_INVALID');
    if (fallback.kind === 'ISSUE' && typeof raw === 'object' && raw !== null && !Array.isArray(raw) && 'kind' in raw && raw.kind === 'ISSUE' && 'cards' in raw && Array.isArray(raw.cards)) {
      // Validate rows independently: a malformed sibling/envelope must not erase a
      // confirmed physical fact. Never persist raw fields or infer vendor aliases.
      for (const candidate of raw.cards) {
        const row = DeviceCommandResultSchema.safeParse({ ...fallback, cards: [candidate] });
        if (row.success && row.data.kind === 'ISSUE') fallback.cards.push(...row.data.cards);
        // The current durable protocol can represent at most 100 facts. Overflow
        // remains UNKNOWN and retains the first 100 validated rows, never SUCCESS.
        if (fallback.cards.length === 100) break;
      }
    }
    return fallback;
  }
  if (parsed.data.kind !== lease.payload.kind) return unknownResult(lease, 'VENDOR_PROTOCOL_INVALID');
  const result = parsed.data;
  if (result.kind === 'ISSUE' && lease.payload.kind === 'ISSUE') {
    const payload = lease.payload;
    const distinctChips = new Set(result.cards.map(card => card.chipSerial));
    const mismatch = distinctChips.size !== result.cards.length || result.cards.length > payload.amount ||
      (result.outcome === 'SUCCESS' && result.cards.length !== payload.amount) || result.cards.some(card => Date.parse(card.validUntil) > Date.parse(payload.validUntil) || Date.parse(card.validFrom) !== Date.parse(payload.validFrom));
    if (mismatch) return { ...result, outcome: 'UNKNOWN', errorCode: 'VENDOR_PROTOCOL_INVALID' };
  }
  if (result.kind === 'DISABLE' && lease.payload.kind === 'DISABLE' && result.chipSerial !== null && result.chipSerial !== lease.payload.chipSerial) return { ...result, outcome: 'UNKNOWN', errorCode: 'CARD_MISMATCH' };
  return result;
}
