import { rmSync } from 'node:fs';
import { afterEach, expect, it } from 'vitest';
import { DeviceCommandResultSchema } from '@hms/contracts';
import { normalizeResult } from '../src/adapter.js';
import { BridgeStore } from '../src/storage.js';
import { directory, lease } from './helpers.js';

const directories: string[] = [];
const card = (chipSerial = '000a-SYNTHETIC') => ({ chipSerial, validFrom: '2099-01-01T00:00:00Z', validUntil: '2099-01-02T00:00:00Z' });
afterEach(() => { for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true }); });

it('DEV-05 KEY-05: malformed ISSUE siblings cannot erase strictly valid card facts from the durable result', () => {
  const command = lease(), first = card(), last = card('000A-SYNTHETIC');
  const raw = { kind: 'ISSUE', outcome: 'SUCCESS', errorCode: null, cards: [first, { ...card('BAD-TIME'), validUntil: 'invalid' }, { ...card('EXTRA'), vendorDetail: 'SYNTHETIC_PRIVATE' }, null, last] };
  const normalized = normalizeResult(command, raw);
  expect(normalized).toEqual({ kind: 'ISSUE', outcome: 'UNKNOWN', errorCode: 'VENDOR_PROTOCOL_INVALID', cards: [first, last] });
  expect(DeviceCommandResultSchema.safeParse(normalized).success).toBe(true);
  const path = directory(); directories.push(path);
  let store = new BridgeStore(path);
  const pending = store.begin(command); store.finish(command.id, normalized); store.close();
  store = new BridgeStore(path);
  try {
    expect(store.get(command.id)).toMatchObject({ state: 'RESULT', reportKey: pending.reportKey, result: normalized });
    expect(store.begin(command).result).toEqual(normalized);
    expect(JSON.stringify(store.get(command.id))).not.toContain('SYNTHETIC_PRIVATE');
  } finally { store.close(); }
  expect(raw.cards).toHaveLength(5);
});

it('DEV-05 KEY-05: duplicate chips retain every confirmed interval including the longer one and stay UNKNOWN', () => {
  const command = lease(), short = { ...card(), validUntil: '2099-01-01T12:00:00Z' }, long = card();
  const normalized = normalizeResult(command, { kind: 'ISSUE', outcome: 'SUCCESS', errorCode: null, cards: [short, long] });
  expect(normalized).toEqual({ kind: 'ISSUE', outcome: 'UNKNOWN', errorCode: 'VENDOR_PROTOCOL_INVALID', cards: [short, long] });
  expect(DeviceCommandResultSchema.safeParse(normalized).success).toBe(true);
  const path = directory(); directories.push(path);
  let store = new BridgeStore(path); store.begin(command); store.finish(command.id, normalized); store.close();
  store = new BridgeStore(path);
  try { expect(store.get(command.id)?.result).toEqual(normalized); } finally { store.close(); }
});

it('DEV-05: an invalid ISSUE envelope retains only validated card fields and cannot claim success', () => {
  const valid = card();
  expect(normalizeResult(lease(), { kind: 'ISSUE', outcome: 'unrecognized', errorCode: null, vendorDetail: 'SYNTHETIC_PRIVATE', cards: [valid] }))
    .toEqual({ kind: 'ISSUE', outcome: 'UNKNOWN', errorCode: 'VENDOR_PROTOCOL_INVALID', cards: [valid] });
});

it('DEV-05: normalization never guesses chip IDs, dates or nested vendor fields', () => {
  for (const cards of [[{ ...card(), chipSerial: 123 }], [{ ...card(), validFrom: null }], [{ ...card(), validUntil: card().validFrom }], [{ card_id: '000a-SYNTHETIC', start: card().validFrom, end: card().validUntil }]]) {
    expect(normalizeResult(lease(), { kind: 'ISSUE', outcome: 'SUCCESS', errorCode: null, cards }))
      .toEqual({ kind: 'ISSUE', outcome: 'UNKNOWN', errorCode: 'VENDOR_PROTOCOL_INVALID', cards: [] });
  }
  expect(normalizeResult(lease(), { code: 0, message: 'synthetic', detail: { cards: [card()] } }))
    .toEqual({ kind: 'ISSUE', outcome: 'UNKNOWN', errorCode: 'VENDOR_PROTOCOL_INVALID', cards: [] });
});

it('DEV-05: wrong command kinds cannot contribute ISSUE facts', () => {
  expect(normalizeResult(lease('READ'), { kind: 'ISSUE', outcome: 'SUCCESS', errorCode: null, cards: [card()] }))
    .toEqual({ kind: 'READ', outcome: 'UNKNOWN', errorCode: 'VENDOR_PROTOCOL_INVALID', card: null });
  expect(normalizeResult(lease(), { kind: 'READ', outcome: 'SUCCESS', errorCode: null, cards: [card()] }))
    .toEqual({ kind: 'ISSUE', outcome: 'UNKNOWN', errorCode: 'VENDOR_PROTOCOL_INVALID', cards: [] });
});

it('DEV-05 KEY-05: valid partial results and exact chip spelling remain unchanged', () => {
  const partial = { kind: 'ISSUE', outcome: 'FAILED', errorCode: 'ENCODER_OFFLINE', cards: [card()] };
  expect(normalizeResult(lease(), partial)).toEqual(partial);
  const complete = { kind: 'ISSUE', outcome: 'SUCCESS', errorCode: null, cards: [card(), card('000A-SYNTHETIC')] };
  expect(normalizeResult(lease(), complete)).toEqual(complete);
});

it('DEV-05 KEY-05: valid facts outside the requested interval remain visible as UNKNOWN', () => {
  const written = { ...card(), validUntil: '2099-01-03T00:00:00Z' };
  expect(normalizeResult(lease(), { kind: 'ISSUE', outcome: 'FAILED', errorCode: 'VENDOR_ERROR', cards: [written] }))
    .toEqual({ kind: 'ISSUE', outcome: 'UNKNOWN', errorCode: 'VENDOR_PROTOCOL_INVALID', cards: [written] });
});

it('DEV-05 KEY-05: over-limit ISSUE facts retain the first 100 strictly valid rows with a bounded UNKNOWN result', () => {
  const command = lease();
  if (command.payload.kind !== 'ISSUE') throw new Error('synthetic ISSUE required');
  command.payload.amount = 100;
  const cards = Array.from({ length: 101 }, (_, index) => card(`SYNTHETIC-${index}`));
  const normalized = normalizeResult(command, { kind: 'ISSUE', outcome: 'SUCCESS', errorCode: null, cards: [null, ...cards] });
  expect(normalized).toEqual({ kind: 'ISSUE', outcome: 'UNKNOWN', errorCode: 'VENDOR_PROTOCOL_INVALID', cards: cards.slice(0, 100) });
  expect(DeviceCommandResultSchema.safeParse(normalized).success).toBe(true);
});
