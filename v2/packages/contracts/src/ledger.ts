import { z } from 'zod';
import { BusinessDateSchema, IdSchema, VersionSchema } from './inventory.js';
import { PersonGenderSchema, personalText } from './reservations.js';
import { CardRiskConfirmationSchema, ConfirmRoomCardsClearedSchema } from './card-risk.js';
import { PrintedCardNumberSchema } from './stay-facts.js';
import { containsSensitivePersonalText } from './privacy-text.js';

const count = z.int32().positive();
const purpose = z.enum(['VISITOR', 'GUEST', 'GUEST_AND_LEADER']);
const status = z.enum(['in_use', 'returned', 'overdue']);
const room = z.strictObject({
  roomId: IdSchema.toLowerCase(),
  gender: PersonGenderSchema.optional().describe('不限性别的房间占房时必填，限定房间可沿用房间规则。'),
});
const rooms = z.array(room).max(500).refine(
  rows => new Set(rows.map(row => row.roomId)).size === rows.length, '同一批次不能重复添加房间。',
);
const fields = {
  recipientName: personalText(100).min(1),
  headcount: count.nullable(),
  cardCount: count,
  expiresOn: BusinessDateSchema.describe('最后有效日，含当天。'),
  purpose,
  teamName: personalText(200),
  remarks: personalText(2000),
  cardNumbers: z.array(PrintedCardNumberSchema.nullable()).max(500),
};

const occupancy = {
  registerOnly: z.boolean().default(false).describe('只登记不占房，有房间时标记待核对。'),
  manualFallback: z.boolean().optional().describe('设备离线时已在必达人工制卡。'),
  confirmCardRisk: CardRiskConfirmationSchema.optional().describe('核对旧卡后，原幂等键带回风险快照并确认。'),
};

export const CreateCardBatchSchema = z.strictObject({
  ...occupancy,
  ...fields,
  approvalInboxId: IdSchema.optional(),
  expectedApprovalProgress: z.strictObject({
    version: VersionSchema,
    total: z.int().nonnegative().nullable(),
    registered: z.int().nonnegative().nullable(),
    batchCount: z.int().nonnegative(),
  }).optional().describe('审批带入时所见版本、总人数、已登记人数和批次数。未知人数传 null。'),
  arrivalOn: BusinessDateSchema.optional(),
  departureOn: BusinessDateSchema.optional(),
  occurredAt: z.iso.datetime({ local: true, offset: true })
    .transform(value => /(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? value : value + '+08:00')
    .optional().describe('实际制卡时间，未带时区按北京时间，限最近 7 天。'),
  headcount: fields.headcount.default(null),
  teamName: fields.teamName.default(''),
  remarks: fields.remarks.default(''),
  cardNumbers: fields.cardNumbers.default([]),
  rooms: rooms.default([]),
}).refine(input => !input.arrivalOn || !input.departureOn || input.arrivalOn < input.departureOn,
  { path: ['departureOn'], message: '离开日期须晚于到达日期。' })
  .refine(input => input.cardNumbers.length <= input.cardCount, { path: ['cardNumbers'], message: '卡号数量超过卡数。' })
  .refine(input => {
    const numbers = input.cardNumbers.filter(value => value !== null);
    return new Set(numbers).size === numbers.length;
  }, { path: ['cardNumbers'], message: '卡面号重复。' });

export const ReturnCardsSchema = z.strictObject({
  expectedReturnedCount: z.int32().nonnegative(),
  count: z.int32().nonnegative(),
  expectedStayVersions: z.record(IdSchema.toLowerCase(), count).optional().describe('仅含本次确认离店的住宿段 ID 和版本。'),
  markedDisabledInLock: z.boolean().optional(),
  expectedRoomLinkIds: z.array(IdSchema.toLowerCase())
    .refine(ids => new Set(ids).size === ids.length, '同一房间关联不能重复。')
    .optional().describe('确认整批必达注销时提交所有当前房间关联 ID，含仅登记和已离店的房间。无房间传空数组。'),
  confirmDeparture: z.boolean().optional().describe('确认离店，未指定房间时结束本批次全部在住段。'),
  departureLinkIds: z.array(IdSchema.toLowerCase()).min(1).max(500)
    .refine(ids => new Set(ids).size === ids.length, '同一房间关联只能选择一次。').optional(),
}).refine(input => input.count > 0 || input.markedDisabledInLock || input.confirmDeparture,
  { path: ['count'], message: '请登记收回张数、注销或确认离店。' })
  .refine(input => input.departureLinkIds === undefined || input.confirmDeparture === true,
    { path: ['departureLinkIds'], message: '选择离店房间时须确认离店。' })
  .refine(input => input.confirmDeparture
    ? input.expectedStayVersions && Object.keys(input.expectedStayVersions).length > 0
    : input.expectedStayVersions === undefined,
  { path: ['expectedStayVersions'], message: '确认离店时须提供所选住宿段的版本。' });
export const EditCardBatchRoomsSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), rooms: rooms.min(1), ...occupancy }),
  z.strictObject({ action: z.literal('remove'), confirmRoomCardsCleared: ConfirmRoomCardsClearedSchema, linkId: IdSchema.toLowerCase(), reason: personalText(500).min(1) }),
]);

export const CardBatchQuerySchema = z.strictObject({
  batchId: IdSchema.toLowerCase().optional(),
  q: z.string().trim().max(200).optional(),
  purpose: purpose.optional(),
  expiresFrom: BusinessDateSchema.optional(),
  expiresTo: BusinessDateSchema.optional(),
  status: status.or(z.literal('all')).default('in_use').describe('在用包含过期未收。'),
  page: z.coerce.number().int().min(1).max(10000000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
}).refine(q => !q.expiresFrom || !q.expiresTo || q.expiresFrom <= q.expiresTo,
  { path: ['expiresTo'], message: '结束日期不得早于开始日期。' });

export const CardBatchSchema = z.strictObject({
  ...fields,
  remarks: z.string().max(2000).refine(value => !containsSensitivePersonalText(value)),
  id: IdSchema,
  approvalInboxId: IdSchema.nullable().optional(),
  approvalRevoked: z.boolean().optional(),
  arrivalOn: BusinessDateSchema.nullable().optional(),
  departureOn: BusinessDateSchema.nullable().optional(),
  issuedBy: IdSchema,
  issuedByName: z.string(),
  issuedAt: z.iso.datetime(),
  returnedCount: z.int32().nonnegative(),
  markedDisabledInLock: z.boolean(),
  needsReview: z.boolean(),
  manualFallback: z.boolean().default(false),
  source: z.enum(['MANUAL', 'IMPORT']),
  withdrawnRoomTokens: z.array(z.string()).optional(),
  status,
  rooms: z.array(z.strictObject({
    linkId: IdSchema, roomId: IdSchema, roomNumber: z.string(), buildingName: z.string(),
    stayId: IdSchema.nullable(), reservationId: IdSchema.nullable(), gender: PersonGenderSchema.nullable(),
    canDepart: z.boolean().optional(),
    departed: z.boolean().optional(),
    stayVersion: count.nullable().optional(),
  })),
});
export const checkoutWarningMessage = '该房正在执行注销，刚做的卡可能已失效，请等注销完成后在必达重新制卡';
export const CardBatchResponseSchema = z.strictObject({
  checkoutWarning: z.strictObject({ roomIds: z.array(IdSchema).min(1), message: z.literal(checkoutWarningMessage) }).optional(),
  batch: CardBatchSchema,
  departedRooms: z.array(z.strictObject({ linkId: IdSchema, roomId: IdSchema, stayId: IdSchema })).optional(),
});
export const CardBatchListSchema = z.strictObject({
  items: z.array(CardBatchSchema), total: z.int().nonnegative(), page: count, pageSize: count,
});

export type CreateCardBatch = z.infer<typeof CreateCardBatchSchema>;
export type ReturnCards = z.infer<typeof ReturnCardsSchema>;
export type EditCardBatchRooms = z.infer<typeof EditCardBatchRoomsSchema>;
export type CardBatchQuery = z.infer<typeof CardBatchQuerySchema>;
export type CardBatch = z.infer<typeof CardBatchSchema>;
export type CardBatchList = z.infer<typeof CardBatchListSchema>;
