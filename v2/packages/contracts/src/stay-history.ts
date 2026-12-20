import { z } from 'zod';
import { BusinessDateSchema, IdSchema } from './inventory.js';
import { OccupantStatusSchema, StayHistoryRangeSchema, StayInstantSchema } from './stay-facts.js';

export const StayHistoryKindSchema = z.enum(['stay', 'card_only', 'other']);
export const StayHistorySearchSchema = z.strictObject({
  q: z.string().trim().max(200).default(''),
  mode: z.enum(['auto', 'person', 'room']).default('auto'),
  kind: StayHistoryKindSchema.or(z.literal('all')).default('all'),
  personId: IdSchema.toLowerCase().optional(),
  roomId: IdSchema.toLowerCase().optional(),
  from: BusinessDateSchema.optional(),
  to: BusinessDateSchema.optional(),
  limit: z.number().int().min(1).max(100).default(50),
  after: z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/u).nullish(),
}).refine(input => !input.from || !input.to || input.from <= input.to, { path: ['to'], message: '结束日期不能早于开始日期' })
  .refine(input => !(input.roomId && input.personId) && !(input.roomId && input.mode === 'person') &&
    !(input.personId && input.mode === 'room'), { path: ['mode'], message: '请指定一种精确查询方式' });

const person = z.strictObject({
  id: IdSchema, name: z.string(), maskedPhone: z.string().nullable(), maskedDocument: z.string().nullable(),
});
const room = z.strictObject({ id: IdSchema, building: z.string(), number: z.string() });
const batch = z.strictObject({
  id: IdSchema, recipientName: z.string(), teamName: z.string().nullable(), issuedAt: StayInstantSchema,
  cardCount: z.number().int().positive(), returnedCount: z.number().int().nonnegative(), expiresOn: BusinessDateSchema,
  status: z.enum(['in_use', 'overdue', 'returned']), needsReview: z.boolean(), markedDisabledInLock: z.boolean(),
  cardNumbers: z.array(z.string()),
});
export const StayHistoryRecordSchema = z.strictObject({
  id: z.string(),
  kind: StayHistoryKindSchema,
  person: person.nullable(),
  room: room.nullable(),
  actualCheckInAt: StayInstantSchema.nullable(),
  actualCheckOutAt: StayInstantSchema.nullable(),
  stay: z.strictObject({ id: IdSchema, occupantId: IdSchema.nullable(), during: StayHistoryRangeSchema }).nullable(),
  reservation: z.strictObject({ id: IdSchema, reference: z.string(), mode: z.enum(['PERSON', 'ROOM_BLOCK']) }).nullable(),
  move: z.strictObject({
    previousStayId: IdSchema.nullable(), previousOccupantId: IdSchema.nullable(),
    nextStayIds: z.array(IdSchema), nextOccupantIds: z.array(IdSchema),
  }).nullable(),
  batch: batch.nullable(),
  cards: z.array(z.strictObject({
    id: IdSchema, printedNumber: z.string().nullable(), issuedAt: StayInstantSchema,
    state: z.enum(['ISSUED', 'LOST', 'RETURNED', 'REVOKED']),
  })),
  status: OccupantStatusSchema.or(batch.shape.status).nullable(),
});
export const StayHistoryResponseSchema = z.strictObject({
  recognized: z.enum(['none', 'person', 'room', 'mixed']),
  people: z.array(person).max(50),
  rooms: z.array(room).max(50),
  counts: z.strictObject({ stay: z.number().int().nonnegative(), card_only: z.number().int().nonnegative(), other: z.number().int().nonnegative() }),
  items: z.array(StayHistoryRecordSchema).max(100),
  nextCursor: z.string().nullable(),
});
export type StayHistorySearch = z.output<typeof StayHistorySearchSchema>;
export type StayHistoryRecord = z.infer<typeof StayHistoryRecordSchema>;
export type StayHistoryResponse = z.infer<typeof StayHistoryResponseSchema>;
