import type { GenderPolicy } from '@hms/db';
import type { InventoryDatabase } from './inventory-common.js';
/** Stay/task queries plug into this port and use the caller's transaction. */
export interface InventoryUse {
  reservationId: string; reservationReference: string; startDate: string; endDate: string | null;
  actualStartDate?: string | null; actualEndDate?: string | null;
  status: 'RESERVED' | 'IN_HOUSE'; gender: Exclude<GenderPolicy, 'ANY'>; bedIds: string[];
  people: number | null; occupiedBeds: number | null; heldBeds: number; unknownReason: string | null;
}
export interface InventoryActivity {
  actualOccupancies?: { from: string; to: string | null; people: number | null; occupiedBeds: number | null; heldBeds: number; unknownReason: string | null }[];
  maintenance?: { from: string; releasedAt: string | null }[];
  uses: InventoryUse[]; cleaning: { from: string; completedOn: string | null }[];
  verificationReasons: { code: string; message: string }[];
}
export interface InventoryFactWindow { from: string; to: string; maxRows: number }
export type InventoryFactsSource = (db: InventoryDatabase, roomIds: readonly string[], window?: InventoryFactWindow) => Promise<ReadonlyMap<string, InventoryActivity>>;
export const INVENTORY_FACTS = Symbol('inventory-facts');
export const noStayFacts: InventoryFactsSource = async () => new Map();
export const emptyActivity = (): InventoryActivity => ({ uses: [], cleaning: [], verificationReasons: [] });
export function overlaps(start: string, end: string | null, otherStart: string, otherEnd: string | null) {
  return (end === null || otherStart < end) && (otherEnd === null || start < otherEnd);
}
