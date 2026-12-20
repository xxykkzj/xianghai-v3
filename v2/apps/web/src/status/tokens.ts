import type { RoomState, TaskStatus } from '@hms/contracts';

export const statusTokens = {
  available: { color: 'var(--state-available-text)', background: 'var(--state-available-bg)' },
  held: { color: 'var(--state-held-text)', background: 'var(--state-held-bg)' },
  'in-house': { color: 'var(--state-in-house-text)', background: 'var(--state-in-house-bg)' },
  cleaning: { color: 'var(--state-cleaning-text)', background: 'var(--state-cleaning-bg)' },
  closed: { color: 'var(--state-closed-text)', background: 'var(--state-closed-bg)' },
  'non-guest': { color: 'var(--state-non-guest-text)', background: 'var(--state-non-guest-bg)' },
  verify: { color: 'var(--state-verify-text)', background: 'var(--state-verify-bg)' },
} as const;
export type StatusToken = keyof typeof statusTokens;

export const roomStatusTokens = {
  AVAILABLE: 'available', HELD: 'held', IN_HOUSE: 'in-house', NEEDS_CLEANING: 'cleaning', CLOSED: 'closed', NON_GUEST: 'non-guest',
} as const satisfies Record<RoomState['baseState'], StatusToken>;

export const taskStatusTokens = {
  PENDING: 'cleaning', IN_PROGRESS: 'in-house', DONE: 'available', CANCELLED: 'closed',
} as const satisfies Record<TaskStatus, StatusToken>;

// Reservation ACTIVE does not mean checked in. Keep its label and stay facts distinct.
export const reservationStatusTokens = {
  ACTIVE: 'held', PARTIALLY_CANCELLED: 'held', CANCELLED: 'closed',
} as const satisfies Record<'ACTIVE' | 'PARTIALLY_CANCELLED' | 'CANCELLED', StatusToken>;
