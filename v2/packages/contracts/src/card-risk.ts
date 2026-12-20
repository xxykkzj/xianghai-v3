import { z } from 'zod';
import { BusinessDateSchema, IdSchema, VersionSchema } from './inventory.js';

const Instant = z.iso.datetime({ offset: true });
export const ConfirmRoomCardsClearedSchema = z.literal(true).optional()
  .describe('已确认这间房的卡已收回或已在必达按房退房。');
export const RoomCardClearanceDetailsSchema = z.object({
  batches: z.array(z.object({
    stayId: IdSchema, roomId: IdSchema, roomNumber: z.string(), buildingName: z.string().optional(),
    outstanding: z.int32().positive(),
  })).min(1),
});

export function roomCardClearanceIntent(input: unknown): { intent: unknown; confirmed: boolean } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { intent: input, confirmed: false };
  const { confirmRoomCardsCleared, ...intent } = input as Record<string, unknown>;
  let confirmed = confirmRoomCardsCleared === true;
  if (Array.isArray(intent['selections'])) {
    intent['selections'] = intent['selections'].map((row: unknown) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
      const { confirmRoomCardsCleared: confirmation, ...selection } = row as Record<string, unknown>;
      confirmed ||= confirmation === true;
      return selection;
    });
  }
  return { intent, confirmed };
}
export const CardRiskActionSchema = z.enum(['ALLOCATE', 'WALK_IN', 'TEAM_ADD', 'MOVE', 'CHECK_IN']);
export const CardRiskConfirmationSchema = z.strictObject({ snapshot: z.string().regex(/^[0-9a-f]{64}$/), confirmed: z.literal(true) });
export const CardRiskCardSchema = z.strictObject({
  id: IdSchema, version: VersionSchema, stayId: IdSchema, state: z.enum(['ISSUED', 'LOST']),
  printedCardNumber: z.string().regex(/^NO\.[0-9]{6}$/).nullable(), chipSerial: z.string().min(1).max(200).nullable(),
  validFrom: Instant, validUntil: Instant, returnRequiredAt: Instant.nullable(),
});
export const CardRiskUnboundCardSchema = z.strictObject({
  commandId: IdSchema, ordinal: z.number().int().min(0).max(99), chipSerial: z.string().min(1).max(200),
  validFrom: Instant, validUntil: Instant, bindingError: z.string().max(100).nullable(),
});
export const CardRiskCommandSchema = z.strictObject({ id: IdSchema, kind: z.literal('ISSUE'), state: z.enum(['CLAIMED', 'UNKNOWN']), validFrom: Instant.nullable(), validUntil: Instant.nullable() });
export const CardRiskRoomSchema = z.strictObject({
  roomId: IdSchema, roomNumber: z.string().max(40), buildingName: z.string().min(1).max(100), cards: z.array(CardRiskCardSchema), unboundCards: z.array(CardRiskUnboundCardSchema),
  batches: z.array(z.strictObject({
    batchId: IdSchema, stayId: IdSchema.nullable(), outstanding: z.int32().positive(), expiresOn: BusinessDateSchema,
    recipientName: z.string().max(100).optional(),
  })).optional(),
  commands: z.array(CardRiskCommandSchema), occupied: z.boolean(), remedy: z.string().min(1).max(500),
});
export const CardRiskSnapshotSchema = z.strictObject({ snapshot: z.string().regex(/^[0-9a-f]{64}$/), action: CardRiskActionSchema, rooms: z.array(CardRiskRoomSchema).min(1).max(500) });
export type CardRiskAction = z.infer<typeof CardRiskActionSchema>;
export type CardRiskConfirmation = z.infer<typeof CardRiskConfirmationSchema>;
export type CardRiskSnapshot = z.infer<typeof CardRiskSnapshotSchema>;
