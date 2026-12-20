import { LocalTimeSchema, OccurrenceSchema, type Occurrence, type StaySettings } from '@hms/contracts';
import { businessDateAt, parseBusinessDate } from './business-date.js';
export type StayPeriod = { from: string; to: string };
export interface OccupantFacts { active: boolean; actualCheckInAt: string | null; actualCheckOutAt: string | null; releaseKind: string | null }
export function resolveStayOccurrence(input: Occurrence, now: Date): Date {
  const parsed = OccurrenceSchema.safeParse(input);
  if (!parsed.success || !Number.isFinite(now.getTime())) throw new Error('STAY_OCCURRENCE_INVALID');
  const at = parsed.data.kind === 'NOW' ? new Date(now) : new Date(parsed.data.occurredAt);
  if (!Number.isFinite(at.getTime()) || at > now) throw new Error('STAY_OCCURRENCE_INVALID');
  businessDateAt(at);
  return at;
}
export function closeStayPeriod(during: StayPeriod, day: string): { during: StayPeriod; emptyOn: string | null } {
  parseBusinessDate(during.from); parseBusinessDate(during.to); parseBusinessDate(day);
  if (during.from >= during.to || day < during.from) throw new Error('STAY_OCCURRENCE_INVALID');
  return { during: { from: during.from, to: day }, emptyOn: day === during.from ? day : null };
}
export function deriveOccupantStatus(facts: OccupantFacts): 'RESERVED' | 'IN_HOUSE' | 'CHECKED_OUT' | 'CANCELLED' | 'UNUSED' | 'NO_SHOW' | 'MOVED' | 'REPLACED' {
  if (facts.active) return facts.actualCheckInAt !== null && facts.actualCheckOutAt === null ? 'IN_HOUSE' : 'RESERVED';
  switch (facts.releaseKind) {
    case 'CANCELLED': case 'UNUSED': case 'NO_SHOW': case 'MOVED': case 'REPLACED': return facts.releaseKind;
    default: return facts.actualCheckInAt === null ? 'CANCELLED' : 'CHECKED_OUT';
  }
}
export interface CheckoutCapacityFacts {
  scope: 'ROOM' | 'PEOPLE'; exclusive: boolean; remainingActual: number; remainingPending: number;
  previouslyUsed: boolean; reservationStatus: 'ACTIVE' | 'PARTIALLY_CANCELLED' | 'CANCELLED'; disposition?: 'KEEP' | 'RELEASE';
}
export function decideCheckoutCapacity(facts: CheckoutCapacityFacts): 'CONTINUE' | 'KEEP' | 'RELEASE' {
  if (facts.scope === 'ROOM') {
    if (facts.disposition !== 'RELEASE') throw new Error('CAPACITY_DISPOSITION_REQUIRED');
    return 'RELEASE';
  }
  if (facts.remainingActual > 0 || facts.remainingPending > 0) return 'CONTINUE';
  if (!facts.exclusive) return 'RELEASE';
  if (!facts.disposition) throw new Error('CAPACITY_DISPOSITION_REQUIRED');
  if (facts.disposition === 'KEEP' && (!facts.previouslyUsed || facts.reservationStatus !== 'ACTIVE')) throw new Error('STAY_STATE_CONFLICT');
  return facts.disposition;
}
export interface RuleStayFacts { plannedDuring: StayPeriod; actualCheckInAt: string | null; actualCheckOutAt: string | null; active: boolean; capacityRetained: boolean; unresolvedCards: boolean }
export type StayRuleAction = 'NO_SHOW' | 'NO_SHOW_BLOCKED' | 'OVERDUE_NOTIFY' | 'OVERDUE_CHECKOUT';
export function evaluateStayRules(facts: RuleStayFacts, settings: Pick<StaySettings, 'noShowEnabled' | 'noShowLocalTime' | 'overdueAutoCheckoutEnabled'>, instant: string | Date): StayRuleAction[] {
  const day = businessDateAt(instant); LocalTimeSchema.parse(settings.noShowLocalTime);
  const timestamp = typeof instant === 'string' ? Date.parse(instant) : instant.getTime();
  const localTime = new Date(timestamp + 8 * 3600000).toISOString().slice(11, 16);
  if (!facts.active || facts.actualCheckOutAt !== null) return [];
  if (facts.actualCheckInAt !== null) return day > facts.plannedDuring.to ? [settings.overdueAutoCheckoutEnabled ? 'OVERDUE_CHECKOUT' : 'OVERDUE_NOTIFY'] : [];
  if (facts.capacityRetained || !settings.noShowEnabled) return [];
  return day > facts.plannedDuring.from || (day === facts.plannedDuring.from && localTime >= settings.noShowLocalTime) ? [facts.unresolvedCards ? 'NO_SHOW_BLOCKED' : 'NO_SHOW'] : [];
}
export interface ManualCardValidity { validFrom: string; validUntil: string }
export function manualCardCoversStay(card: ManualCardValidity, during: StayPeriod, at: Date | string, expiryLocalTime: string | null): boolean {
  try {
    businessDateAt(card.validFrom); businessDateAt(card.validUntil); businessDateAt(at); parseBusinessDate(during.to);
    const start = Date.parse(card.validFrom), end = Date.parse(card.validUntil), now = at instanceof Date ? at.getTime() : Date.parse(at);
    if (start >= end || now < start || now >= end || businessDateAt(card.validUntil) < during.to) return false;
    if (expiryLocalTime !== null) {
      LocalTimeSchema.parse(expiryLocalTime);
      if (end !== Date.parse(`${during.to}T${expiryLocalTime}:00+08:00`)) return false;
    }
    return true;
  } catch { return false; }
}
export interface StayCardFact extends ManualCardValidity { state: 'ISSUED' | 'RETURNED' | 'REVOKED' | 'LOST'; source: 'MANUAL' | 'DEVICE'; stayId: string }
export function isStayCardReady(stay: { id: string; during: StayPeriod }, keyMode: 'NONE' | 'MANUAL' | 'DEVICE', cards: readonly StayCardFact[], expiryLocalTime: string | null, at: Date | string): boolean {
  if (keyMode === 'NONE') return true;
  if (keyMode === 'DEVICE' && expiryLocalTime === null) return false;
  return cards.some((card) => card.stayId === stay.id && card.source === keyMode && card.state === 'ISSUED' && manualCardCoversStay(card, stay.during, at, expiryLocalTime));
}
