import { z } from 'zod';
import { RoomCheckoutImpactSchema } from './room-checkout.js';
import { IdSchema, VersionSchema } from './inventory.js';
import { OccurrenceSchema } from './stay-facts.js';
import { StaySelectionSchema } from './stays.js';

/** Source departures only. This read model grants no authority to dispatch a device command. */
export const DepartureDevicePreviewRequestSchema = z.strictObject({
  operation: z.enum(['CHECK_OUT', 'MOVE']),
  expectedVersion: VersionSchema,
  selections: z.array(StaySelectionSchema).min(1).max(500).refine(rows => new Set(rows.map(row => row.stayId)).size === rows.length, '同一住宿段只能选择一次。'),
  occurrence: OccurrenceSchema,
});
export const DepartureDevicePreviewResponseSchema = z.strictObject({
  rooms: z.array(z.strictObject({ roomId: IdSchema, roomNumber: z.string().max(100), buildingName: z.string().min(1).max(100), buildingId: IdSchema, impact:RoomCheckoutImpactSchema })).max(500),
});
export type DepartureDevicePreviewRequest = z.infer<typeof DepartureDevicePreviewRequestSchema>;
