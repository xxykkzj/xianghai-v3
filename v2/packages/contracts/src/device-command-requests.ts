import { z } from 'zod';
import { IdSchema, VersionSchema } from './inventory.js';
import { apiErrorSchema } from './errors.js';
import { StayInstantSchema, StayReasonSchema } from './stay-facts.js';
import { DeviceChipSerialSchema, DeviceCommandPayloadSchema, DeviceCommandResultSchema, DeviceCommandStateSchema } from './devices.js';
export const CreateDeviceCommandSchema = z.discriminatedUnion('kind', [
 z.object({ kind: z.literal('READ'), deskId: IdSchema }).strict(),
 z.object({ kind: z.literal('ISSUE'), deskId: IdSchema, roomStayId: IdSchema, expectedStayVersion: VersionSchema, amount: z.number().int().min(1).max(100).default(1) }).strict(),
 z.object({ kind: z.literal('DISABLE'), deskId: IdSchema, keyCardId: IdSchema, expectedCardVersion: VersionSchema }).strict(),
]);
export type CreateDeviceCommand = z.infer<typeof CreateDeviceCommandSchema>;
export const ReconcileDeviceCommandSchema = z.discriminatedUnion('decision', [
 z.object({ decision: z.literal('REGISTER_CARD'), readCommandId: IdSchema, expectedStayVersion: VersionSchema, reason: StayReasonSchema, confirmedPhysicalReview: z.literal(true) }).strict(),
 z.object({ decision: z.literal('ALLOW_REISSUE'), readCommandId: IdSchema, expectedStayVersion: VersionSchema, reason: StayReasonSchema, confirmedPhysicalReview: z.literal(true), acknowledgedUnverifiedCount: z.number().int().min(0).max(100) }).strict(),
]);
export type ReconcileDeviceCommand = z.infer<typeof ReconcileDeviceCommandSchema>;
export const DeviceCommandReconciliationSchema = z.object({ id: IdSchema, readCommandId: IdSchema, decision: z.enum(['REGISTER_CARD','ALLOW_REISSUE']), keyCardId: IdSchema.nullable(), confirmedCount: z.number().int().min(0).max(100), unverifiedCount: z.number().int().min(0).max(100), createdAt: StayInstantSchema }).strict();
export const StaffDeviceCommandSchema = z.object({
 id: IdSchema, deskId: IdSchema, deviceId: IdSchema, reservationId: IdSchema.nullable().default(null), currentStayVersion: VersionSchema.nullable().default(null), roomId: IdSchema.nullable(), roomStayId: IdSchema.nullable(), keyCardId: IdSchema.nullable(),
 state: DeviceCommandStateSchema, payload: DeviceCommandPayloadSchema, createdAt: StayInstantSchema, claimedAt: StayInstantSchema.nullable(), unknownAfter: StayInstantSchema.nullable(), finishedAt: StayInstantSchema.nullable(),
 businessState: z.enum(['PENDING', 'APPLIED', 'REQUIRES_RECONCILIATION', 'NO_CHANGE']), businessError: z.string().min(1).max(100).nullable(),
 confirmedCardCount: z.number().int().min(0).max(100).default(0), unverifiedCardCount: z.number().int().min(0).max(100).default(0), allowedReissue: z.boolean().default(false),
 reconciliations: z.array(DeviceCommandReconciliationSchema).max(201).default([]),
 result: DeviceCommandResultSchema.nullable(), cards: z.array(z.object({ ordinal: z.number().int().min(0).max(99), chipSerial: DeviceChipSerialSchema, validFrom: StayInstantSchema, validUntil: StayInstantSchema, keyCardId: IdSchema.nullable(), voidedAt: StayInstantSchema.nullable().default(null), bindingError: z.string().min(1).max(100).nullable() }).strict()).max(100),
}).strict();
export const StaffDeviceCommandResponseSchema = z.object({ command: StaffDeviceCommandSchema }).strict();
export type StaffDeviceCommand = z.infer<typeof StaffDeviceCommandSchema>;
export const DeviceCommandReceiptScopeSchema = z.object({ deskId: IdSchema, roomId: IdSchema.nullable() }).strict();
export const DeviceCommandRejectionSchema = apiErrorSchema.extend({ details: z.object({ commandScope: DeviceCommandReceiptScopeSchema }).strict() });
export const DeviceCommandOperationReceiptSchema = z.discriminatedUnion('state', [
 z.object({ state: z.literal('NOT_FOUND') }).strict(),
 z.object({ state: z.literal('COMPLETED'), status: z.number().int().min(200).max(599), body: z.union([StaffDeviceCommandResponseSchema, DeviceCommandRejectionSchema]) }).strict(),
]);
