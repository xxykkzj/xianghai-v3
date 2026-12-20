import { businessDateAt, parseBusinessDate } from './business-date.js';
import type { RoomState, FloorTotals } from '@hms/contracts';

export interface DateRange { from: string; to: string }
export interface RoomStateContext { asOf: string }
export interface MaintenanceBlockFact { from: string; releasedAt: string | null }
export interface RoomStateFacts {
  kind: 'GUEST' | 'UTILITY';
  bedCount: number;
  closures: readonly (DateRange & { active: boolean })[];
  /** Actual stay dates. Null end means not checked out; planned departure does not release occupancy. */
  occupancies: readonly { from: string; to: string | null; people: number | null; occupiedBeds: number | null; heldBeds: number; unknownReason: string | null }[];
  reservations: readonly (DateRange & { active: boolean; heldBeds: number })[];
  cleaning: readonly { from: string; completedOn: string | null }[];
  /** Planned closure remains finite; this retained fact describes actual admission blocking. */
  maintenance?: readonly MaintenanceBlockFact[];
  verificationReasons: readonly { code: string; message: string }[];
}

function count(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('房态数量必须为非负整数。');
}
function validateRange(from: string, to: string | null, allowEmpty = false): void {
  parseBusinessDate(from);
  if (to !== null && (parseBusinessDate(to) < from || (!allowEmpty && to === from))) throw new Error('结束日期必须晚于开始日期。');
}
function contains(range: { from: string; to: string | null }, date: string): boolean {
  return range.from <= date && (range.to === null || date < range.to);
}
function sumKnown(values: readonly (number | null)[]): number | null {
  return values.some((value) => value === null) ? null : values.reduce<number>((total, value) => total + (value ?? 0), 0);
}
function tomorrow(date: string): string | null {
  const utc = new Date(`${date}T00:00:00.000Z`);
  utc.setUTCDate(utc.getUTCDate() + 1);
  return utc.getUTCFullYear() > 9999 ? null : parseBusinessDate(utc.toISOString().slice(0, 10));
}

/** Shared rule for room maps and statistics. Allocation must ALSO validate its full date range in the database. */
export function deriveRoomState(facts: RoomStateFacts, businessDate: string, context?: RoomStateContext): RoomState {
  const day = parseBusinessDate(businessDate);
  const asOfDay = context === undefined ? null : businessDateAt(context.asOf);
  const maintenance = facts.maintenance ?? [];
  if (maintenance.length > 0 && context === undefined) throw new Error('维修实际阻塞事实必须提供服务器核对时间。');
  const blockers = maintenance.map(block => {
    businessDateAt(block.from);
    if (block.releasedAt !== null) businessDateAt(block.releasedAt);
    return { from: Date.parse(block.from), releasedAt: block.releasedAt === null ? null : Date.parse(block.releasedAt) };
  });
  // Future queries use finite plans only. Past dates are Beijing day-end snapshots;
  // today uses the supplied trusted instant, including the exact release edge.
  const referenceAt = context === undefined || asOfDay === null || day > asOfDay ? null
    : day === asOfDay ? Date.parse(context.asOf) : Date.parse(`${day}T23:59:59.999+08:00`);
  const maintenanceBlocked = referenceAt !== null && blockers.some(block => block.from <= referenceAt
    && (block.releasedAt === null || referenceAt < block.releasedAt));
  count(facts.bedCount);
  for (const closure of facts.closures) validateRange(closure.from, closure.to);
  for (const reservation of facts.reservations) { validateRange(reservation.from, reservation.to); count(reservation.heldBeds); }
  for (const occupancy of facts.occupancies) {
    validateRange(occupancy.from, occupancy.to, true);
    if (occupancy.people !== null) count(occupancy.people);
    if (occupancy.occupiedBeds !== null) count(occupancy.occupiedBeds);
    count(occupancy.heldBeds);
  }
  for (const task of facts.cleaning) {
    parseBusinessDate(task.from);
    if (task.completedOn !== null && parseBusinessDate(task.completedOn) < task.from) throw new Error('清扫完成日期不能早于开始日期。');
  }
  const verificationReasons = facts.verificationReasons.map((reason) => ({ ...reason }));
  const result: RoomState = { baseState: 'AVAILABLE', needsVerification: verificationReasons.length > 0,
    verificationReasons, people: 0, occupiedBeds: 0, heldBeds: 0, unknownReason: null };
  if (facts.kind === 'UTILITY') return { ...result, baseState: 'NON_GUEST' };
  const actual = facts.occupancies.filter((item) => contains(item, day));
  const nextDay = tomorrow(day);
  const reservations = facts.reservations.filter((item) => item.active && (contains(item, day) || (nextDay !== null && contains(item, nextDay))));
  result.people = sumKnown(actual.map((item) => item.people));
  result.occupiedBeds = sumKnown(actual.map((item) => item.occupiedBeds));
  if (result.people === null || result.occupiedBeds === null) {
    result.unknownReason = [...new Set(actual.filter((item) => item.people === null || item.occupiedBeds === null).map((item) => item.unknownReason || '实际入住人数或床位未登记。'))].join('；').slice(0, 300);
  }
  // A reservation ending today and another beginning tomorrow must not be added as simultaneous capacity.
  // Actual occupancy and reservation adapters must provide disjoint facts for the same stay.
  result.heldBeds = Math.min(facts.bedCount, Math.max(...(nextDay === null ? [day] : [day, nextDay]).map((date) =>
    facts.occupancies.filter((item) => contains(item, date)).reduce((sum, item) => sum + item.heldBeds, 0)
    + reservations.filter((item) => contains(item, date)).reduce((sum, item) => sum + item.heldBeds, 0))));
  if (maintenanceBlocked || facts.closures.some((item) => item.active && contains(item, day))) result.baseState = 'CLOSED';
  else if (actual.length > 0) result.baseState = 'IN_HOUSE';
  else if (facts.cleaning.some((task) => task.from <= day && (task.completedOn === null || day < task.completedOn))) result.baseState = 'NEEDS_CLEANING';
  else if (reservations.length > 0) result.baseState = 'HELD';
  return result;
}

/** Totals use the derived state once, retaining known subtotals whenever any room has unknown actual counts. */
export function summarizeRoomStates(rooms: readonly { kind: 'GUEST' | 'UTILITY'; bedCount: number; state: RoomState }[]): FloorTotals {
  const result: FloorTotals = { rooms: 0, utilityRooms: 0, beds: 0, people: 0, occupiedBeds: 0, heldBeds: 0,
    unknownPeopleRooms: 0, knownPeople: 0, knownOccupiedBeds: 0, unknownOccupiedBedRooms: 0,
    closed: 0, inHouse: 0, needsCleaning: 0, held: 0, available: 0, needsVerification: 0 };
  for (const room of rooms) {
    if (room.kind === 'UTILITY') { result.utilityRooms++; continue; }
    result.rooms++; result.beds += room.bedCount; result.heldBeds += room.state.heldBeds;
    if (room.state.people === null) result.unknownPeopleRooms++; else result.knownPeople += room.state.people;
    if (room.state.occupiedBeds === null) result.unknownOccupiedBedRooms++; else result.knownOccupiedBeds += room.state.occupiedBeds;
    if (room.state.needsVerification) result.needsVerification++;
    switch (room.state.baseState) {
      case 'CLOSED': result.closed++; break;
      case 'IN_HOUSE': result.inHouse++; break;
      case 'NEEDS_CLEANING': result.needsCleaning++; break;
      case 'HELD': result.held++; break;
      case 'AVAILABLE': result.available++; break;
      case 'NON_GUEST': throw new Error('客房不能使用辅助房状态。');
    }
  }
  result.people = result.unknownPeopleRooms === 0 ? result.knownPeople : null;
  result.occupiedBeds = result.unknownOccupiedBedRooms === 0 ? result.knownOccupiedBeds : null;
  return result;
}
