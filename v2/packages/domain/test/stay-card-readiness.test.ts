import { describe, expect, it } from 'vitest';
import { isStayCardReady, manualCardCoversStay, type StayCardFact } from '../src/stays.js';
const stay = { id: 'synthetic-stay', during: { from: '2099-06-01', to: '2099-06-04' } };
const at = '2099-06-01T04:00:00.000Z';
const card: StayCardFact = { stayId: stay.id, source: 'DEVICE', state: 'ISSUED', validFrom: '2099-05-31T16:00:00.000Z', validUntil: '2099-06-04T04:00:00.000Z' };
describe('KEY-01 KEY-06 STAY-01 card readiness across modes', () => {
  it('a registered device card for this stay allows actual arrival when its validity exactly covers the configured departure', () => {
    expect(isStayCardReady(stay, 'DEVICE', [card], '12:00', at)).toBe(true);
  });
  it('another stay, a manual card or missing departure configuration cannot satisfy DEVICE readiness', () => {
    for (const changed of [{ ...card, stayId: 'other-stay' }, { ...card, source: 'MANUAL' as const }]) expect(isStayCardReady(stay, 'DEVICE', [changed], '12:00', at)).toBe(false);
    expect(isStayCardReady(stay, 'DEVICE', [card], null, at)).toBe(false);
  });
  it('lost, returned and revoked device cards never count as ready', () => {
    for (const state of ['LOST', 'RETURNED', 'REVOKED'] as const) expect(isStayCardReady(stay, 'DEVICE', [{ ...card, state }], '12:00', at)).toBe(false);
  });
  it('both modes reject a short or overlong card after the departure cutoff is configured', () => {
    for (const source of ['MANUAL', 'DEVICE'] as const) {
      for (const validUntil of ['2099-06-04T03:59:59.999Z', '2099-06-04T04:00:00.001Z', '2099-06-05T04:00:00.000Z']) expect(isStayCardReady(stay, source, [{ ...card, source, validUntil }], '12:00', at)).toBe(false);
      expect(isStayCardReady(stay, source, [{ ...card, source }], '12:00', at)).toBe(true);
    }
  });
  it('actual arrival must fall inside the card interval, including its exclusive expiry', () => {
    for (const instant of ['2099-05-31T15:59:59.999Z', card.validUntil]) expect(isStayCardReady(stay, 'DEVICE', [card], '12:00', instant)).toBe(false);
  });
  it('manual facts can be recorded before a cutoff exists but later configuration cannot accept an overlong existing card', () => {
    const overlong = { ...card, source: 'MANUAL' as const, validUntil: '2099-06-05T04:00:00.000Z' };
    expect(isStayCardReady(stay, 'MANUAL', [overlong], null, at)).toBe(true);
    expect(isStayCardReady(stay, 'MANUAL', [overlong], '12:00', at)).toBe(false);
    expect(manualCardCoversStay(overlong, stay.during, at, '12:00')).toBe(false);
    expect(isStayCardReady(stay, 'MANUAL', [card], '12:00', at)).toBe(false);
  });
  it('NONE keeps allowing arrival without a card', () => {
    expect(isStayCardReady(stay, 'NONE', [], null, at)).toBe(true);
  });
});
