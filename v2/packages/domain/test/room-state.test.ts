import { describe, expect, it } from 'vitest';
import { deriveRoomState, summarizeRoomStates, type RoomStateFacts } from '../src/room-state.js';
const day = '2026-10-02';
const empty = (): RoomStateFacts => ({ kind: 'GUEST', bedCount: 4, closures: [], occupancies: [], reservations: [], cleaning: [], verificationReasons: [] });
const occupied = { from: '2026-10-01', to: null, people: 2, occupiedBeds: 2, heldBeds: 4, unknownReason: null };

describe('INV-04 room state from effective facts only', () => {
  it('retains actual occupancy under closure and verification overlays, without changing the source', () => {
    const facts: RoomStateFacts = { ...empty(), closures: [{ from: day, to: '2026-10-04', active: true }], occupancies: [occupied], cleaning: [{ from: day, completedOn: null }], reservations: [{ from: day, to: '2026-10-04', active: true, heldBeds: 4 }], verificationReasons: [{ code: 'CARD_UNKNOWN', message: '房卡结果待核对。' }] };
    const before = structuredClone(facts);
    expect(deriveRoomState(facts, day)).toEqual({ baseState: 'CLOSED', needsVerification: true, verificationReasons: [{ code: 'CARD_UNKNOWN', message: '房卡结果待核对。' }], people: 2, occupiedBeds: 2, heldBeds: 4, unknownReason: null });
    expect(facts).toEqual(before);
    expect(deriveRoomState({ ...facts, closures: [] }, day).baseState).toBe('IN_HOUSE');
    expect(deriveRoomState({ ...facts, closures: [], occupancies: [] }, day).baseState).toBe('NEEDS_CLEANING');
    expect(deriveRoomState({ ...facts, closures: [], occupancies: [], cleaning: [] }, day).baseState).toBe('HELD');
    expect(deriveRoomState(empty(), day).baseState).toBe('AVAILABLE');
  });
  it('INV-D uses left-closed right-open dates and ignores cancelled closures and reservations', () => {
    for (const closure of [{ from: '2026-10-01', to: day, active: true }, { from: day, to: '2026-10-03', active: false }, { from: '2026-10-03', to: '2026-10-04', active: true }]) {
      expect(deriveRoomState({ ...empty(), closures: [closure] }, day).baseState).toBe('AVAILABLE');
    }
    expect(deriveRoomState({ ...empty(), closures: [{ from: day, to: '2026-10-03', active: true }] }, day).baseState).toBe('CLOSED');
    expect(deriveRoomState({ ...empty(), reservations: [{ from: day, to: '2026-10-04', active: false, heldBeds: 4 }] }, day).baseState).toBe('AVAILABLE');
  });
  it('includes tomorrow reservations across month/year/leap-day boundaries, but excludes day after tomorrow', () => {
    for (const [today, tomorrow, after] of [['2026-12-31', '2027-01-01', '2027-01-02'], ['2028-02-28', '2028-02-29', '2028-03-01'], ['2026-10-31', '2026-11-01', '2026-11-02']] as const) {
      expect(deriveRoomState({ ...empty(), reservations: [{ from: tomorrow, to: after, active: true, heldBeds: 2 }] }, today).baseState).toBe('HELD');
      expect(deriveRoomState({ ...empty(), reservations: [{ from: after, to: '2029-01-01', active: true, heldBeds: 2 }] }, today).baseState).toBe('AVAILABLE');
    }
  });
  it('keeps an overdue open actual stay occupied and stops at actual checkout', () => {
    expect(deriveRoomState({ ...empty(), occupancies: [occupied] }, '2026-11-01').baseState).toBe('IN_HOUSE');
    expect(deriveRoomState({ ...empty(), occupancies: [{ ...occupied, to: day }] }, day).baseState).toBe('AVAILABLE');
    expect(deriveRoomState({ ...empty(), occupancies: [{ ...occupied, from: '2026-10-03' }] }, day).people).toBe(0);
  });
  it('uses known actual occupants only, never exclusive capacity or a team roster as people', () => {
    expect(deriveRoomState({ ...empty(), occupancies: [occupied] }, day)).toMatchObject({ people: 2, occupiedBeds: 2, heldBeds: 4 });
    const unknown = deriveRoomState({ ...empty(), occupancies: [{ ...occupied, people: null, occupiedBeds: null, unknownReason: '团队按房管理，人数未登记。' }] }, day);
    expect(unknown).toMatchObject({ baseState: 'IN_HOUSE', people: null, occupiedBeds: null, heldBeds: 4, unknownReason: '团队按房管理，人数未登记。' });
  });
  it('requires every cleaning task to complete and excludes utility rooms', () => {
    expect(deriveRoomState({ ...empty(), cleaning: [{ from: day, completedOn: day }, { from: day, completedOn: null }] }, day).baseState).toBe('NEEDS_CLEANING');
    expect(deriveRoomState({ ...empty(), cleaning: [{ from: day, completedOn: day }] }, day).baseState).toBe('AVAILABLE');
    expect(deriveRoomState({ ...empty(), kind: 'UTILITY', bedCount: 0 }, day)).toMatchObject({ baseState: 'NON_GUEST', people: 0, occupiedBeds: 0, heldBeds: 0 });
  });
  it('does not double count sequential reservations or turn held capacity into people', () => {
    expect(deriveRoomState({ ...empty(), reservations: [{ from: day, to: '2026-10-03', active: true, heldBeds: 4 }, { from: '2026-10-03', to: '2026-10-04', active: true, heldBeds: 4 }] }, day)).toMatchObject({ heldBeds: 4, people: 0, occupiedBeds: 0 });
  });
  it('rejects malformed dates and negative or fractional quantities before calculating', () => {
    expect(() => deriveRoomState(empty(), '2026-02-30')).toThrow();
    expect(() => deriveRoomState({ ...empty(), bedCount: -1 }, day)).toThrow();
    expect(() => deriveRoomState({ ...empty(), closures: [{ from: day, to: day, active: true }] }, day)).toThrow();
    expect(() => deriveRoomState({ ...empty(), occupancies: [{ ...occupied, people: 1.5 }] }, day)).toThrow();
  });
  it('accepts the last supported date and zero-night completed history without false occupancy', () => {
    expect(deriveRoomState(empty(), '9999-12-31').baseState).toBe('AVAILABLE');
    expect(deriveRoomState({ ...empty(), occupancies: [{ ...occupied, from: day, to: day }], cleaning: [{ from: day, completedOn: null }] }, day)).toMatchObject({ baseState: 'NEEDS_CLEANING', people: 0 });
  });
  it('INV-J summaries preserve known subtotals and unknown rooms without counting utility capacity', () => {
    const rooms = [
      { kind: 'GUEST' as const, bedCount: 4, state: deriveRoomState({ ...empty(), occupancies: [occupied] }, day) },
      { kind: 'GUEST' as const, bedCount: 4, state: deriveRoomState({ ...empty(), occupancies: [{ ...occupied, people: null, occupiedBeds: null, unknownReason: '人数未登记。' }] }, day) },
      { kind: 'UTILITY' as const, bedCount: 0, state: deriveRoomState({ ...empty(), kind: 'UTILITY', bedCount: 0 }, day) },
    ];
    expect(summarizeRoomStates(rooms)).toEqual({ rooms: 2, utilityRooms: 1, beds: 8, people: null, occupiedBeds: null, heldBeds: 8, knownPeople: 2, knownOccupiedBeds: 2, unknownPeopleRooms: 1, unknownOccupiedBedRooms: 1, closed: 0, inHouse: 2, needsCleaning: 0, held: 0, available: 0, needsVerification: 0 });
  });
});
