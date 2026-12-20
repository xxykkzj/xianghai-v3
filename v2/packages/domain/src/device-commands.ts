/** Device liveness is independent of a physical request that may still be writing cards. */
export const DEVICE_OFFLINE_AFTER_MS = 60_000;
export const VENDOR_REQUEST_TIMEOUT_MS = 300_000;
export const DEVICE_UNKNOWN_AFTER_MS = 360_000;
export type PhysicalCommandState = 'PENDING' | 'CLAIMED' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN';
export function deviceIsOnline(lastSeenAt: Date | null, now: Date): boolean {
  if (!lastSeenAt) return false;
  const age = now.valueOf() - lastSeenAt.valueOf();
  return age >= 0 && age <= DEVICE_OFFLINE_AFTER_MS;
}
export function deviceCommandNeedsReconciliation(state: PhysicalCommandState, claimedAt: Date | null, now: Date): boolean {
  return state === 'CLAIMED' && claimedAt !== null && now.valueOf() - claimedAt.valueOf() >= DEVICE_UNKNOWN_AFTER_MS;
}
export interface IssueClassification {
  state: 'SUCCEEDED' | 'FAILED' | 'UNKNOWN';
  confirmedChipSerials: string[];
  remainingCount: number;
  needsReconciliation: boolean;
}
/** Input is the adapter's normalized confirmed-success list, never an inferred card count. */
export function classifyIssueResult(amount: number, confirmedChipSerials: readonly string[], errorCode: string | null): IssueClassification {
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 100) throw new Error('DEVICE_AMOUNT_INVALID');
  // Preserve case and leading zeros: vendor chip encodings are not interchangeable.
  const cards = [...new Set(confirmedChipSerials)];
  const inconsistent = cards.length !== confirmedChipSerials.length || cards.length > amount || (errorCode === null && cards.length !== amount);
  return {
    state: inconsistent ? 'UNKNOWN' : errorCode === null ? 'SUCCEEDED' : 'FAILED',
    confirmedChipSerials: cards,
    remainingCount: Math.max(0, amount - cards.length),
    needsReconciliation: inconsistent,
  };
}
