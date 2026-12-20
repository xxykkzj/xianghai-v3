import { StayHistorySearchSchema, type Capability, type StayHistorySearch } from '@hms/contracts';

export type HistoryTarget = { personId: string } | { roomId: string };

export function canReadStayHistory(has: (capability: Capability) => boolean) {
  return has('people.read') && has('reservations.read');
}

export function historyQuery(q: string, kind: StayHistorySearch['kind'], target?: HistoryTarget) {
  return StayHistorySearchSchema.parse({
    q: target ? '' : q,
    kind,
    mode: target ? ('personId' in target ? 'person' : 'room') : 'auto',
    ...target,
  });
}

export function hasHistoryQuery(input: StayHistorySearch) {
  return Boolean(input.q || input.personId || input.roomId);
}
