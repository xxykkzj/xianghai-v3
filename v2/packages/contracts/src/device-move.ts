import { z } from 'zod';
import { IdSchema, VersionSchema } from './inventory.js';
import { MoveStaySchema } from './stays.js';
import { StayInstantSchema, StayReasonSchema } from './stay-facts.js';
import { DeviceChipSerialSchema, DeviceCommandStateSchema } from './devices.js';
import { apiErrorSchema } from './errors.js';
export const PrepareDeviceMoveSchema = z.strictObject({ deskId: IdSchema, amount: z.number().int().min(1).max(100), move: MoveStaySchema }).refine(v => v.move.occurrence.kind === 'NOW' && v.move.targetManualCards.length === 0 && !v.move.devicePreparationId, '设备换房准备只支持即时操作且不能附带人工卡或已有准备。');
export const ReissueDeviceMoveSchema = z.strictObject({ amount: z.number().int().min(1).max(100) });
const proof = { commandId: IdSchema, readCommandId: IdSchema, reason: StayReasonSchema, confirmedPhysicalReview: z.literal(true) };
export const RecoverDeviceMoveCardSchema = z.strictObject({ commandId: IdSchema, readCommandId: IdSchema, expectedTargetStayVersion: VersionSchema, reason: StayReasonSchema, confirmedPhysicalReview: z.literal(true) });
export const ReconcileDeviceMoveSchema = z.discriminatedUnion('decision', [
 z.strictObject({ ...proof, decision: z.literal('REGISTER_CARD') }),
 z.strictObject({ ...proof, decision: z.literal('ALLOW_REISSUE'), acknowledgedUnverifiedCount: z.number().int().min(0).max(100) }),
]);
export const DeviceMovePreparationSchema = z.strictObject({
 id: IdSchema, reservationId: IdSchema, sourceStayId: IdSchema, sourceRoomId: IdSchema, targetStayId: IdSchema, targetRoomId: IdSchema, deskId: IdSchema,
 move: MoveStaySchema, currentTargetStayVersion: VersionSchema.nullable(), commandId: IdSchema, readyCardCount: z.number().int().min(0).max(100), unverifiedCardCount: z.number().int().nonnegative(), canReissue: z.boolean(), canCommit: z.boolean(), consumedAt: StayInstantSchema.nullable(), targetError: z.string().nullable(),
 commands: z.array(z.strictObject({ id: IdSchema, state: DeviceCommandStateSchema, amount: z.number().int(), confirmedCardCount: z.number().int(), unverifiedCardCount: z.number().int(), allowedReissue: z.boolean() })).max(100),
 cards: z.array(z.strictObject({ id: IdSchema, commandId: IdSchema, chipSerial: DeviceChipSerialSchema, validFrom: StayInstantSchema, validUntil: StayInstantSchema, keyCardId: IdSchema.nullable() })).max(100),
});
export const DeviceMovePreparationResponseSchema = z.strictObject({ preparation: DeviceMovePreparationSchema });
export const DeviceMoveRejectionSchema = apiErrorSchema.extend({ details: z.strictObject({ moveScope: z.strictObject({ deskId: IdSchema, reservationId: IdSchema, sourceStayId: IdSchema, targetRoomId: IdSchema }) }) });
export const DeviceMoveOperationReceiptSchema = z.discriminatedUnion('state', [z.strictObject({ state: z.literal('NOT_FOUND') }), z.strictObject({ state: z.literal('COMPLETED'), status: z.number().int(), body: z.union([DeviceMovePreparationResponseSchema, DeviceMoveRejectionSchema]) })]);
export type PrepareDeviceMove = z.infer<typeof PrepareDeviceMoveSchema>;
export type ReissueDeviceMove = z.infer<typeof ReissueDeviceMoveSchema>;
export type ReconcileDeviceMove = z.infer<typeof ReconcileDeviceMoveSchema>;
export type DeviceMovePreparation = z.infer<typeof DeviceMovePreparationSchema>;

export type RecoverDeviceMoveCard = z.infer<typeof RecoverDeviceMoveCardSchema>;
