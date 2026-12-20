import { RoomCheckoutDeskSelectionsSchema } from './room-checkout.js';
import { ConfirmRoomCardsClearedSchema, CardRiskConfirmationSchema } from './card-risk.js';
import { z } from 'zod';
import { BusinessDateSchema, IdSchema, VersionSchema } from './inventory.js';
import { AllocationModeSchema, StayOperationReceiptBodySchema } from './reservations.js';
import { OccurrenceSchema, PrintedCardNumberSchema, StayInstantSchema, StayReasonSchema } from './stay-facts.js';
const unique = (ids: readonly string[]) => new Set(ids).size === ids.length;
const Ids = z.array(IdSchema).max(500).refine(unique, '编号不能重复。');
const BaseSelection = { stayId: IdSchema, expectedStayVersion: VersionSchema };
export const StaySelectionSchema = z.discriminatedUnion('scope', [
  z.strictObject({ ...BaseSelection, scope: z.literal('ROOM') }),
  z.strictObject({ ...BaseSelection, scope: z.literal('PEOPLE'), occupantIds: Ids.min(1) }),
]);
const uniqueStays = (rows: readonly { stayId: string }[]) => unique(rows.map((row) => row.stayId));
export const CheckInSchema = z.strictObject({ cardRiskConfirmation: CardRiskConfirmationSchema.optional(), expectedVersion: VersionSchema, selections: z.array(StaySelectionSchema).min(1).max(500).refine(uniqueStays, '同一住宿段只能选择一次。'), occurrence: OccurrenceSchema });
export const CheckOutSelectionSchema = z.discriminatedUnion('scope', [
  z.strictObject({ ...BaseSelection, scope: z.literal('ROOM'), confirmRoomCardsCleared: ConfirmRoomCardsClearedSchema, returnCardIds: Ids, capacityDisposition: z.literal('RELEASE') }),
  z.strictObject({ ...BaseSelection, scope: z.literal('PEOPLE'), occupantIds: Ids.min(1), returnCardIds: Ids, capacityDisposition: z.enum(['KEEP', 'RELEASE']).optional() }),
]);
export const CheckOutSchema = z.strictObject({ deviceCheckouts: RoomCheckoutDeskSelectionsSchema.optional(), expectedVersion: VersionSchema, selections: z.array(CheckOutSelectionSchema).min(1).max(500).refine(uniqueStays, '同一住宿段只能选择一次。'), occurrence: OccurrenceSchema });
export const ExtendStaySchema = z.strictObject({ expectedVersion: VersionSchema, expectedStayVersion: VersionSchema, newTo: BusinessDateSchema, reason: StayReasonSchema, occurrence: OccurrenceSchema });
export const ManualCardRegistrationSchema = z.strictObject({ printedCardNumber: PrintedCardNumberSchema, validFrom: StayInstantSchema, validUntil: StayInstantSchema, issueKind: z.enum(['NEW', 'COPY']), confirmedPrepared: z.literal(true), replacesCardId: IdSchema.nullable() }).refine((card) => Date.parse(card.validFrom) < Date.parse(card.validUntil), { message: '房卡失效时间必须晚于生效时间。', path: ['validUntil'] });
const cards = z.array(ManualCardRegistrationSchema).min(1).max(100).refine((rows) => unique(rows.map((row) => row.printedCardNumber)), '本次房卡号不能重复。');
export const RecordManualCardsSchema = z.strictObject({ expectedVersion: VersionSchema, expectedStayVersion: VersionSchema, cards, occurrence: OccurrenceSchema });
const MoveFields = { confirmRoomCardsCleared: ConfirmRoomCardsClearedSchema, devicePreparationId: IdSchema.optional(), deviceCheckouts: RoomCheckoutDeskSelectionsSchema.optional(), cardRiskConfirmation: CardRiskConfirmationSchema.optional(), expectedVersion: VersionSchema, expectedStayVersion: VersionSchema, targetStayId: IdSchema, targetRoomId: IdSchema, targetRoomVersion: VersionSchema, allocationMode: AllocationModeSchema, reason: StayReasonSchema, occurrence: OccurrenceSchema, targetManualCards: z.array(ManualCardRegistrationSchema).max(100).refine((rows) => unique(rows.map((row) => row.printedCardNumber)), '本次房卡号不能重复。') };
export const MoveStaySchema = z.discriminatedUnion('scope', [z.strictObject({ ...MoveFields, scope: z.literal('ROOM') }), z.strictObject({ ...MoveFields, scope: z.literal('PEOPLE'), occupantIds: Ids.min(1) })]);
const CardActionFields = { expectedVersion: VersionSchema, occurrence: OccurrenceSchema };
export const RecordCardPrintedNumberSchema = z.strictObject({ expectedVersion: VersionSchema, printedCardNumber: PrintedCardNumberSchema, reason: StayReasonSchema });
export const RecordCardReturnSchema = z.strictObject({ ...CardActionFields, confirmedReturned: z.literal(true) });
export const RecordCardVoidSchema = z.strictObject({ ...CardActionFields, reason: StayReasonSchema, confirmedVoided: z.literal(true) });
export const RecordCardLostSchema = z.strictObject({ ...CardActionFields, reason: StayReasonSchema });
export const StayOperationResponseSchema = StayOperationReceiptBodySchema;
export type CheckInInput = z.infer<typeof CheckInSchema>;
export type CheckOutInput = z.infer<typeof CheckOutSchema>;
export type StaySelection = z.infer<typeof StaySelectionSchema>;
export type CheckOutSelection = z.infer<typeof CheckOutSelectionSchema>;
export type ExtendStayInput = z.infer<typeof ExtendStaySchema>;
export type MoveStayInput = z.infer<typeof MoveStaySchema>;
export type ManualCardRegistration = z.infer<typeof ManualCardRegistrationSchema>;
export type RecordManualCardsInput = z.infer<typeof RecordManualCardsSchema>;
export type RecordCardPrintedNumberInput = z.infer<typeof RecordCardPrintedNumberSchema>;
export type CardMutationInput = z.infer<typeof RecordCardReturnSchema> | z.infer<typeof RecordCardVoidSchema> | z.infer<typeof RecordCardLostSchema>;
export type StayOperationResponse = z.infer<typeof StayOperationResponseSchema>;
