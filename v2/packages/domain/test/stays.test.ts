import { describe, expect, it } from 'vitest';
import * as domain from '../src/index.js';
const during = { from: '2026-10-03', to: '2026-10-05' };
describe('M3 pure stay decisions', () => {
  it('STAY-06 INV-D truncates a same-day departure to anchored zero nights without inventing a bed night', () => {
    expect(domain.closeStayPeriod).toBeDefined();
    expect(domain.closeStayPeriod(during, '2026-10-03')).toEqual({ during: { from: '2026-10-03', to: '2026-10-03' }, emptyOn: '2026-10-03' });
    expect(domain.closeStayPeriod(during, '2026-10-04')).toEqual({ during: { from: '2026-10-03', to: '2026-10-04' }, emptyOn: null });
    expect(() => domain.closeStayPeriod(during, '2026-10-02')).toThrow();
  });
  it('INV-F rejects future backfill and ambiguous local timestamps', () => {
    expect(domain.resolveStayOccurrence).toBeDefined();
    const now = new Date('2026-10-03T12:00:00Z');
    expect(domain.resolveStayOccurrence({ kind: 'NOW' }, now).toISOString()).toBe(now.toISOString());
    expect(() => domain.resolveStayOccurrence({ kind: 'BACKFILL', occurredAt: '2026-10-04T00:00:00Z', reason: '补录' }, now)).toThrow();
    expect(() => domain.resolveStayOccurrence({ kind: 'BACKFILL', occurredAt: '2026-10-03T10:00:00', reason: '补录' }, now)).toThrow();
  });
  it('STAY-01 STAY-02 counts actual people separately from pending arrivals and keeps used history', () => {
    expect(domain.deriveOccupantStatus).toBeDefined();
    expect(domain.deriveOccupantStatus({ active: true, actualCheckInAt: null, actualCheckOutAt: null, releaseKind: null })).toBe('RESERVED');
    expect(domain.deriveOccupantStatus({ active: true, actualCheckInAt: '2026-10-03T00:00:00Z', actualCheckOutAt: null, releaseKind: null })).toBe('IN_HOUSE');
    expect(domain.deriveOccupantStatus({ active: false, actualCheckInAt: '2026-10-03T00:00:00Z', actualCheckOutAt: '2026-10-03T01:00:00Z', releaseKind: 'CHECKED_OUT' })).toBe('CHECKED_OUT');
  });
  it('STAY-02 the last exclusive person needs explicit disposition and a partially cancelled order cannot KEEP', () => {
    expect(domain.decideCheckoutCapacity).toBeDefined();
    const facts = { scope: 'PEOPLE' as const, exclusive: true, remainingActual: 0, remainingPending: 0, previouslyUsed: true, reservationStatus: 'ACTIVE' as const };
    expect(() => domain.decideCheckoutCapacity(facts)).toThrow('CAPACITY_DISPOSITION_REQUIRED');
    expect(domain.decideCheckoutCapacity({ ...facts, disposition: 'KEEP' })).toBe('KEEP');
    expect(() => domain.decideCheckoutCapacity({ ...facts, disposition: 'KEEP', reservationStatus: 'PARTIALLY_CANCELLED' })).toThrow();
    expect(domain.decideCheckoutCapacity({ ...facts, remainingPending: 1 })).toBe('CONTINUE');
  });
  it('STAY-07 STAY-08 default no-show cutoff is Beijing 22:00, departure day is not overdue, unresolved cards block release', () => {
    expect(domain.evaluateStayRules).toBeDefined();
    const settings = { noShowEnabled: true, noShowLocalTime: '22:00', overdueAutoCheckoutEnabled: false };
    const pending = { plannedDuring: during, actualCheckInAt: null, actualCheckOutAt: null, active: true, capacityRetained: false, unresolvedCards: false };
    expect(domain.evaluateStayRules(pending, settings, '2026-10-03T13:59:59Z')).toEqual([]);
    expect(domain.evaluateStayRules(pending, settings, '2026-10-03T14:00:00Z')).toEqual(['NO_SHOW']);
    expect(domain.evaluateStayRules({ ...pending, unresolvedCards: true }, settings, '2026-10-03T14:00:00Z')).toEqual(['NO_SHOW_BLOCKED']);
    const actual = { ...pending, actualCheckInAt: '2026-10-03T00:00:00Z' };
    expect(domain.evaluateStayRules(actual, settings, '2026-10-05T12:00:00Z')).toEqual([]);
    expect(domain.evaluateStayRules(actual, settings, '2026-10-05T16:00:00Z')).toEqual(['OVERDUE_NOTIFY']);
    expect(domain.evaluateStayRules({ ...pending, capacityRetained: true }, settings, '2026-10-03T14:00:00Z')).toEqual([]);
  });
  it('KEY-01 KEY-03 KEY-06 actual manual validity covers arrival and planned departure, without an invented noon expiry', () => {
    expect(domain.manualCardCoversStay).toBeDefined();
    const card = { validFrom: '2026-10-03T00:00:00+08:00', validUntil: '2026-10-05T00:00:00+08:00' };
    expect(domain.manualCardCoversStay(card, during, '2026-10-03T01:00:00+08:00', null)).toBe(true);
    expect(domain.manualCardCoversStay(card, during, '2026-10-03T01:00:00+08:00', '12:00')).toBe(false);
    expect(domain.manualCardCoversStay(card, during, card.validUntil, null)).toBe(false);
  });
});
