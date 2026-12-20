import { z } from 'zod';
import { BusinessDateSchema, IdSchema } from './inventory.js';
import { PersonGenderSchema, personalText } from './reservations.js';
import { PrintedCardNumberSchema } from './stay-facts.js';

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

export const CreateCardBatchSchema = z.strictObject({
  ...fields,
  headcount: fields.headcount.default(null),
  teamName: fields.teamName.default(''),
  remarks: fields.remarks.default(''),
  cardNumbers: fields.cardNumbers.default([]),
  rooms: rooms.default([]),
  registerOnly: z.boolean().default(false).describe('只登记不占房，标记待核对。'),
}).refine(input => input.cardNumbers.length <= input.cardCount, { path: ['cardNumbers'], message: '卡号数量超过卡数。' })
  .refine(input => {
    const numbers = input.cardNumbers.filter(value => value !== null);
    return new Set(numbers).size === numbers.length;
  }, { path: ['cardNumbers'], message: '卡面号重复。' });

export const ReturnCardsSchema = z.strictObject({ count, markedDisabledInLock: z.boolean().optional() });
export const EditCardBatchRoomsSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), rooms: rooms.min(1), registerOnly: z.boolean().default(false) }),
  z.strictObject({ action: z.literal('remove'), linkId: IdSchema.toLowerCase(), reason: personalText(500).min(1) }),
]);

export const CardBatchQuerySchema = z.strictObject({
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
  id: IdSchema,
  issuedBy: IdSchema,
  issuedByName: z.string(),
  issuedAt: z.iso.datetime(),
  returnedCount: z.int32().nonnegative(),
  markedDisabledInLock: z.boolean(),
  needsReview: z.boolean(),
  source: z.literal('MANUAL'),
  status,
  rooms: z.array(z.strictObject({
    linkId: IdSchema, roomId: IdSchema, roomNumber: z.string(), buildingName: z.string(),
    stayId: IdSchema.nullable(), reservationId: IdSchema.nullable(), gender: PersonGenderSchema.nullable(),
  })),
});
export const CardBatchResponseSchema = z.strictObject({ batch: CardBatchSchema });
export const CardBatchListSchema = z.strictObject({
  items: z.array(CardBatchSchema), total: z.int().nonnegative(), page: count, pageSize: count,
});

export type CreateCardBatch = z.infer<typeof CreateCardBatchSchema>;
export type ReturnCards = z.infer<typeof ReturnCardsSchema>;
export type EditCardBatchRooms = z.infer<typeof EditCardBatchRoomsSchema>;
export type CardBatchQuery = z.infer<typeof CardBatchQuerySchema>;
export type CardBatch = z.infer<typeof CardBatchSchema>;
export type CardBatchList = z.infer<typeof CardBatchListSchema>;
