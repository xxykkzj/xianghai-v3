import { CardRiskSnapshotSchema } from './card-risk.js';
import { z } from 'zod';
import { containsSensitivePersonalText } from './privacy-text.js';
import { BusinessDateSchema, DateRangeSchema, IdSchema, VersionSchema } from './inventory.js';

export const StayReasonSchema = z.string().trim().min(1).max(500).refine(value => !containsSensitivePersonalText(value), '请勿在原因中填写证件号或联系电话，请使用专用字段。');
export const StayInstantSchema = z.iso.datetime({ offset: true });
export const OccurrenceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('NOW') }),
  z.strictObject({ kind: z.literal('BACKFILL'), occurredAt: StayInstantSchema, reason: StayReasonSchema }),
]);
export const StayHistoryRangeSchema = z.strictObject({ from: BusinessDateSchema, to: BusinessDateSchema }).refine((range) => range.from <= range.to, '历史结束日期不能早于开始日期。');
export const OccupantStatusSchema = z.enum(['RESERVED', 'IN_HOUSE', 'CHECKED_OUT', 'CANCELLED', 'UNUSED', 'NO_SHOW', 'MOVED', 'REPLACED']);
export const StayOccupantSchema = z.strictObject({
  id: IdSchema, version: VersionSchema, memberId: IdSchema, personId: IdSchema, bedId: IdSchema,
  during: StayHistoryRangeSchema, originalDuring: DateRangeSchema.nullable(), emptyOn: BusinessDateSchema.nullable(),
  status: OccupantStatusSchema, active: z.boolean(), actualCheckInAt: StayInstantSchema.nullable(), actualCheckOutAt: StayInstantSchema.nullable(),
  releaseKind: z.string().max(40).nullable(), releaseReason: z.string().max(500).nullable(), previousOccupantId: IdSchema.nullable(),
}).refine((occupant) => occupant.during.from !== occupant.during.to || (!occupant.active && occupant.emptyOn === occupant.during.from), { message: '零晚人员历史必须已结束并保留对应业务日期。', path: ['during'] });
export const StayCardSafetySchema = z.strictObject({ keyMode: z.enum(['NONE', 'MANUAL', 'DEVICE']), ready: z.boolean(), outstandingCardIds: z.array(IdSchema), pendingReturnCardIds: z.array(IdSchema) });
export const StayOperationSchema = z.strictObject({ id: IdSchema, type: z.string().min(1).max(100), occurredAt: StayInstantSchema, recordedAt: StayInstantSchema, affectedStayIds: z.array(IdSchema), affectedOccupantIds: z.array(IdSchema), createdStayIds: z.array(IdSchema) });
export const CleaningTaskSummarySchema = z.strictObject({ id: IdSchema, roomId: IdSchema, status: z.enum(['PENDING', 'IN_PROGRESS', 'DONE', 'CANCELLED']), actionable: z.boolean().optional() });
export const PendingReturnCardSchema = z.strictObject({ id: IdSchema, stayId: IdSchema, roomId: IdSchema, state: z.enum(['ISSUED', 'LOST']) });
/** Only the printed number is canonicalized; chip identifiers must remain separate. */
export const PrintedCardNumberSchema = z.string().trim().regex(/^(?:NO\.)?[0-9]{1,6}$/i, '请填写 1–6 位数字的卡面号，例如 31 或 NO.000031。').overwrite(value => `NO.${value.replace(/^NO\./i, '').padStart(6, '0')}`);
export const KeyCardSchema = z.strictObject({
  id: IdSchema, version: VersionSchema, reservationId: IdSchema, stayId: IdSchema, roomId: IdSchema,
  roomNumber: z.string().min(1).max(40), lockCode: z.string().max(100).nullable(), serial: z.string().min(1).max(100),
  printedCardNumber: z.string().regex(/^NO\.[0-9]{6}$/).nullable(), chipSerial: z.string().min(1).max(200).nullable(), issuedBy: IdSchema.nullable(), issuedByName: z.string().max(200).nullable(), issuedAt: StayInstantSchema,
  state: z.enum(['ISSUED', 'RETURNED', 'REVOKED', 'LOST']), source: z.enum(['MANUAL', 'DEVICE']), issueKind: z.enum(['NEW', 'COPY']),
  validFrom: StayInstantSchema, validUntil: StayInstantSchema, returnRequiredAt: StayInstantSchema.nullable(),
  returnRequiredReason: z.enum(['CHECKOUT', 'EXTEND', 'MOVE']).nullable(), replacesCardId: IdSchema.nullable(),
});
export const KeyCardsResponseSchema = z.strictObject({ cards: z.array(KeyCardSchema).max(2000) });
export const LocalTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, '请填写有效的北京时间 HH:mm。');
const SettingsFields = { noShowEnabled: z.boolean(), noShowLocalTime: LocalTimeSchema, overdueAutoCheckoutEnabled: z.boolean(), cardExpiryLocalTime: LocalTimeSchema.nullable() };
export const StaySettingsSchema = z.strictObject({ version: VersionSchema, ...SettingsFields });
export const UpdateStaySettingsSchema = z.strictObject({ expectedVersion: VersionSchema, ...SettingsFields, reason: StayReasonSchema });
export const StaySettingsResponseSchema = z.strictObject({ settings: StaySettingsSchema });
export const StayWorkKindSchema = z.enum(['ARRIVAL', 'DEPARTURE', 'OVERDUE', 'NO_SHOW_BLOCKED', 'PENDING_RETURN']);
export const StayWorklistQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  after: z.string().min(1).max(1024).regex(/^[A-Za-z0-9_-]+$/).optional(),
  kind: StayWorkKindSchema.optional(),
});
export const StayWorkPersonSchema = z.strictObject({ occupantId: IdSchema, memberId: IdSchema, personId: IdSchema, name: z.string().min(1).max(200) });
export const StayWorkItemSchema = z.strictObject({
  stayId: IdSchema, reservationId: IdSchema, reservationReference: z.string(), roomId: IdSchema, roomNumber: z.string(),
  during: StayHistoryRangeSchema, kind: StayWorkKindSchema, mode: z.enum(['PERSON', 'ROOM_BLOCK']),
  occupantIds: z.array(IdSchema).max(1), person: StayWorkPersonSchema.nullable(), message: z.string().max(500),
}).refine(item => item.person !== null
  ? item.mode === 'PERSON' && item.kind !== 'PENDING_RETURN' && item.occupantIds.length === 1 && item.occupantIds[0] === item.person.occupantId
  : item.occupantIds.length === 0 && (item.mode === 'ROOM_BLOCK' || item.kind === 'PENDING_RETURN'), '待办人员必须对应真实住宿人员。');
export const StayWorklistResponseSchema = z.strictObject({ businessDate: BusinessDateSchema, asOf: StayInstantSchema, items: z.array(StayWorkItemSchema).max(100), nextCursor: z.string().max(1024).nullable() });
export const StayIssueSchema = z.strictObject({ code: z.string().min(1).max(100), message: z.string().max(500), stayId: IdSchema.nullable(), roomId: IdSchema.nullable(), occupantIds: z.array(IdSchema), conflictingStayId: IdSchema.nullable(), reservationId: IdSchema.nullable().optional(), reservationReference: z.string().max(100).nullable().optional(), during: StayHistoryRangeSchema.nullable() });
export const StayPreviewResponseSchema = z.strictObject({ cardRisk: CardRiskSnapshotSchema.nullable().optional(), allowed: z.boolean(), issues: z.array(StayIssueSchema), affectedStayIds: z.array(IdSchema), affectedOccupantIds: z.array(IdSchema) });
export type Occurrence = z.infer<typeof OccurrenceSchema>;
export type StayOccupant = z.infer<typeof StayOccupantSchema>;
export type KeyCard = z.infer<typeof KeyCardSchema>;
export type StaySettings = z.infer<typeof StaySettingsSchema>;
export type StayIssue = z.infer<typeof StayIssueSchema>;
