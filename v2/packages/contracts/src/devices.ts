import { z } from 'zod';
import { apiErrorSchema } from './errors.js';
import { IdSchema, VersionSchema } from './inventory.js';
import { StayInstantSchema, StayReasonSchema } from './stay-facts.js';

const uniqueIds = z.array(IdSchema).max(500).refine(ids => new Set(ids).size === ids.length, '编号不能重复。');
const programVersion = z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/).max(80);
const secret = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const DeviceAdapterStateSchema = z.enum(['READY', 'OFFLINE', 'ERROR', 'UNKNOWN']);
export const DeviceChipSerialSchema = z.string().min(1).max(200).refine(value => value.trim() === value && !/[\u0000-\u001f\u007f-\u009f]/u.test(value), '芯片序列号格式无效。');
export const CreateDeskSchema = z.strictObject({ name: StayReasonSchema.pipe(z.string().max(80)), buildingIds: uniqueIds.refine(ids => ids.length > 0, '请指定可用楼栋。'), staffIds: uniqueIds });
export const UpdateDeskSchema = CreateDeskSchema.extend({ expectedVersion: VersionSchema, active: z.boolean() });
export const DeskSchema = CreateDeskSchema.extend({ id: IdSchema, version: VersionSchema, active: z.boolean() });
export const DeskResponseSchema = z.strictObject({ desk: DeskSchema });
export const DesksResponseSchema = z.strictObject({ desks: z.array(DeskSchema).max(500) });
export const PairDeviceSchema = z.strictObject({ pairingCode: secret, clientSecret: secret, programVersion });
export const CreateDevicePairingSchema = z.strictObject({ deskId: IdSchema, expectedDeskVersion: VersionSchema });
export const DevicePairingSchema = z.strictObject({ id: IdSchema, deskId: IdSchema, createdAt: StayInstantSchema, expiresAt: StayInstantSchema, state: z.enum(['ACTIVE', 'CONSUMED', 'REVOKED', 'EXPIRED']) });
export const DevicePairingsResponseSchema = z.strictObject({ pairings: z.array(DevicePairingSchema).max(500) });
export const DevicePairingResponseSchema = z.strictObject({ pairing: DevicePairingSchema });
export const CreateDevicePairingResponseSchema = z.strictObject({ pairing: DevicePairingSchema, code: secret.nullable(), codeAvailable: z.boolean() }).refine(value => value.codeAvailable === (value.code !== null), '配对码状态不一致。');
export const DeviceSchema = z.strictObject({ id: IdSchema, deskId: IdSchema, version: VersionSchema, state: z.enum(['ACTIVE', 'REVOKED']), programVersion, lastSeenAt: StayInstantSchema.nullable(), online: z.boolean(), adapterState: DeviceAdapterStateSchema, createdAt: StayInstantSchema, revokedAt: StayInstantSchema.nullable() });
export const DeviceResponseSchema = z.strictObject({ device: DeviceSchema });
export const DevicesResponseSchema = z.strictObject({ devices: z.array(DeviceSchema).max(500) });
export const DeviceHeartbeatSchema = z.strictObject({ programVersion, adapterState: DeviceAdapterStateSchema, executingCommandId: IdSchema.nullable() });
export const RevokeDeviceSchema = z.strictObject({ expectedVersion: VersionSchema, reason: StayReasonSchema });
export const RevokeDevicePairingSchema = z.strictObject({ reason: StayReasonSchema });
export const PairDeviceResponseSchema = z.strictObject({ device: DeviceSchema });

const lockCode = z.string().trim().min(1).max(100);
const interval = { validFrom: StayInstantSchema, validUntil: StayInstantSchema };
const validInterval = (value: { validFrom: string; validUntil: string }) => Date.parse(value.validFrom) < Date.parse(value.validUntil);
export const IssueDevicePayloadSchema = z.strictObject({ kind: z.literal('ISSUE'), lockCode, amount: z.number().int().min(1).max(100), issueKind: z.enum(['NEW', 'COPY']), ...interval }).refine(validInterval, '房卡失效时间必须晚于生效时间。');
export const DeviceCommandPayloadSchema = z.discriminatedUnion('kind', [
  IssueDevicePayloadSchema,
  z.strictObject({ kind: z.literal('READ') }),
  z.strictObject({ kind: z.literal('DISABLE'), chipSerial: DeviceChipSerialSchema }),
  z.strictObject({ kind: z.literal('CHECKOUT'), lockCode }),
]);
export const DeviceResultErrorSchema = z.enum(['NO_CARD', 'ENCODER_OFFLINE', 'DUPLICATE_CARD', 'CARD_MISMATCH', 'VENDOR_ERROR', 'VENDOR_PROTOCOL_INVALID', 'NETWORK_TIMEOUT', 'SERVICE_STOPPED', 'UNKNOWN']);
const resultFields = { outcome: z.enum(['SUCCESS', 'FAILED', 'UNKNOWN']), errorCode: DeviceResultErrorSchema.nullable() };
const writtenCard = z.strictObject({ chipSerial: DeviceChipSerialSchema, ...interval }).refine(validInterval, '房卡期限无效。');
const readCard = z.strictObject({ chipSerial: DeviceChipSerialSchema, lockCode, ...interval }).refine(validInterval, '读卡期限无效。');
/** Independent observed fields, never a proof that a guest card has a complete usable interval. */
export const DeviceReadObservationSchema = z.strictObject({
  chipSerial: DeviceChipSerialSchema.nullable(), lockCode: lockCode.nullable(),
  validFrom: StayInstantSchema.nullable(), validUntil: StayInstantSchema.nullable(), guestCard: z.boolean().nullable(),
}).refine(value => Object.values(value).some(field => field !== null), '部分读卡回报必须含已读到的字段。');
export type DeviceReadObservation = z.infer<typeof DeviceReadObservationSchema>;
export const DeviceCommandResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('ISSUE'), ...resultFields, cards: z.array(writtenCard).max(100) }),
  z.strictObject({ kind: z.literal('READ'), ...resultFields, card: readCard.nullable(), observations: z.array(DeviceReadObservationSchema).max(2).optional() }),
  z.strictObject({ kind: z.literal('DISABLE'), ...resultFields, chipSerial: DeviceChipSerialSchema.nullable() }),
  z.strictObject({ kind: z.literal('CHECKOUT'), ...resultFields }),
]).superRefine((value, context) => {
  if (value.kind === 'READ' && value.observations?.length && (value.card !== null || value.outcome === 'SUCCESS')) context.addIssue({ code: 'custom', message: '部分读卡观察不能声明完整卡或执行成功。' });
  if ((value.outcome === 'SUCCESS') !== (value.errorCode === null)) context.addIssue({ code: 'custom', message: '执行状态与错误码不一致。' });
  if (value.outcome === 'SUCCESS' && ((value.kind === 'READ' && value.card === null) || (value.kind === 'DISABLE' && value.chipSerial === null) || (value.kind === 'ISSUE' && value.cards.length === 0))) context.addIssue({ code: 'custom', message: '成功回报缺少已确认的卡信息。' });
});
export const DeviceCommandStateSchema = z.enum(['PENDING', 'CLAIMED', 'SUCCEEDED', 'FAILED', 'UNKNOWN']);
export const DeviceClaimSchema = z.strictObject({});
export const DeviceCommandLeaseSchema = z.strictObject({ id: IdSchema, payload: DeviceCommandPayloadSchema, claimedAt: StayInstantSchema, unknownAfter: StayInstantSchema });
export const DeviceClaimResponseSchema = z.strictObject({ command: DeviceCommandLeaseSchema.nullable() });
export type DeviceDesk = z.infer<typeof DeskSchema>;
export type Device = z.infer<typeof DeviceSchema>;
export type DeviceHeartbeat = z.infer<typeof DeviceHeartbeatSchema>;
export type DeviceCommandPayload = z.infer<typeof DeviceCommandPayloadSchema>;
export type DeviceCommandResult = z.infer<typeof DeviceCommandResultSchema>;
export type DeviceCommandLease = z.infer<typeof DeviceCommandLeaseSchema>;

export const DeviceOperationReceiptSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('NOT_FOUND') }),
  z.strictObject({ state: z.literal('COMPLETED'), status: z.number().int().min(200).max(599), body: z.union([
    DeskResponseSchema, DeviceResponseSchema, DevicePairingResponseSchema,
    z.strictObject({ pairing: DevicePairingSchema, code: z.null(), codeAvailable: z.literal(false) }), apiErrorSchema,
  ]) }),
]);

export const DeviceCommandAcceptedSchema = z.strictObject({ accepted: z.literal(true) });
