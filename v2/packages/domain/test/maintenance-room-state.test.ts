import { describe, expect, it } from 'vitest';
import { deriveRoomState, type RoomStateFacts } from '../src/room-state.js';
const facts = (): RoomStateFacts => ({ kind: 'GUEST', bedCount: 4, closures: [], occupancies: [], reservations: [], cleaning: [], verificationReasons: [] });
const asOf = '2026-10-03T08:00:00+08:00';
const open = { from: '2026-10-01T15:00:00+08:00', releasedAt: null };

describe('HK-05 INV-04 finite maintenance plans and actual operational blockers', () => {
  it('HK-05 keeps an overdue unfinished repair closed without modifying its expired finite plan', () => {
    const input = { ...facts(), maintenance: [open], closures: [{ from: '2026-10-01', to: '2026-10-02', active: true }] };
    const before = structuredClone(input);
    expect(deriveRoomState(input, '2026-10-03', { asOf }).baseState).toBe('CLOSED');
    expect(input).toEqual(before);
  });
  it('HK-05 refuses an implicit client clock when actual maintenance facts exist', () => {
    expect(() => deriveRoomState({ ...facts(), maintenance: [open] }, '2026-10-03')).toThrow();
    expect(deriveRoomState({ ...facts(), maintenance: [] }, '2026-10-03').baseState).toBe('AVAILABLE');
    expect(deriveRoomState(facts(), '2026-10-03')).toEqual(deriveRoomState(facts(), '2026-10-03', { asOf }));
  });
  it('HK-05 does not spread an unfinished actual repair across every future booking date', () => {
    const input = { ...facts(), maintenance: [open], closures: [{ from: '2026-10-05', to: '2026-10-07', active: true }] };
    expect(deriveRoomState(input, '2026-10-04', { asOf }).baseState).toBe('AVAILABLE');
    expect(deriveRoomState(input, '2026-10-05', { asOf }).baseState).toBe('CLOSED');
    expect(deriveRoomState(input, '2026-10-07', { asOf }).baseState).toBe('AVAILABLE');
  });
  it('HK-05 uses the exact current release edge and does not fabricate a whole extra day', () => {
    const input = { ...facts(), maintenance: [{ ...open, releasedAt: asOf }] };
    expect(deriveRoomState(input, '2026-10-03', { asOf: '2026-10-03T07:59:59.999+08:00' }).baseState).toBe('CLOSED');
    expect(deriveRoomState(input, '2026-10-03', { asOf }).baseState).toBe('AVAILABLE');
    expect(deriveRoomState({ ...facts(), maintenance: [{ from: asOf, releasedAt: null }] }, '2026-10-03', { asOf }).baseState).toBe('CLOSED');
  });
  it('HK-05 retains completed historical blockers at the selected Beijing day-end snapshot', () => {
    const input = { ...facts(), maintenance: [{ from: '2026-10-01T15:59:59.999Z', releasedAt: '2026-10-01T16:00:00Z' }] };
    expect(deriveRoomState(input, '2026-10-01', { asOf }).baseState).toBe('CLOSED');
    expect(deriveRoomState(input, '2026-10-02', { asOf }).baseState).toBe('AVAILABLE');
  });
  it('HK-05 allows completion before a scheduled repair starts as an empty actual blocking interval', () => {
    const input = { ...facts(), maintenance: [{ from: '2026-10-04T00:00:00+08:00', releasedAt: '2026-10-03T07:00:00+08:00' }] };
    expect(deriveRoomState(input, '2026-10-03', { asOf }).baseState).toBe('AVAILABLE');
    expect(deriveRoomState(input, '2026-10-04', { asOf: '2026-10-04T12:00:00+08:00' }).baseState).toBe('AVAILABLE');
    expect(deriveRoomState({ ...facts(), maintenance: [{ from: asOf, releasedAt: asOf }] }, '2026-10-03', { asOf }).baseState).toBe('AVAILABLE');
  });
  it('HK-04 HK-05 completion does not clear another closure or unfinished cleaning', () => {
    const input = { ...facts(), maintenance: [{ ...open, releasedAt: asOf }] };
    expect(deriveRoomState({ ...input, closures: [{ from: '2026-10-03', to: '2026-10-04', active: true }] }, '2026-10-03', { asOf }).baseState).toBe('CLOSED');
    expect(deriveRoomState({ ...input, cleaning: [{ from: '2026-10-03', completedOn: null }] }, '2026-10-03', { asOf }).baseState).toBe('NEEDS_CLEANING');
    expect(deriveRoomState({ ...input, maintenance: [...input.maintenance, open] }, '2026-10-03', { asOf }).baseState).toBe('CLOSED');
  });
  it('INV-04 preserves actual counts and verification overlays underneath maintenance', () => {
    const state = deriveRoomState({ ...facts(), maintenance: [open], occupancies: [{ from: '2026-10-02', to: null, people: 2, occupiedBeds: 2, heldBeds: 4, unknownReason: null }], verificationReasons: [{ code: 'CHECK_REQUIRED', message: '需要现场核对。' }] }, '2026-10-03', { asOf });
    expect(state).toMatchObject({ baseState: 'CLOSED', people: 2, occupiedBeds: 2, heldBeds: 4, needsVerification: true });
    expect(deriveRoomState({ ...facts(), kind: 'UTILITY', bedCount: 0, maintenance: [open] }, '2026-10-03', { asOf }).baseState).toBe('NON_GUEST');
  });
  it('HK-05 validates timestamps and never trusts normalized invalid calendar dates or missing zones', () => {
    for (const invalid of ['2026-02-30T00:00:00Z', '2026-10-03T08:00:00', '2026-10-03T25:00:00Z', 'not-a-time']) {
      expect(() => deriveRoomState({ ...facts(), maintenance: [{ from: invalid, releasedAt: null }] }, '2026-10-03', { asOf })).toThrow();
      expect(() => deriveRoomState({ ...facts(), maintenance: [{ ...open, releasedAt: invalid }] }, '2026-10-03', { asOf })).toThrow();
      expect(() => deriveRoomState(facts(), '2026-10-03', { asOf: invalid })).toThrow();
    }
  });
});
