import { z } from 'zod';
import { BusinessDateSchema, IdSchema } from './inventory.js';

export const LedgerImportMaxRows = 2000;
const rowNumber = z.int().min(3).max(LedgerImportMaxRows + 2);
const candidate = z.object({ roomId: IdSchema, roomNumber: z.string(), buildingName: z.string() });
const roomToken = z.object({
  text: z.string(), roomNumber: z.string(), gender: z.enum(['MALE', 'FEMALE']).nullable(),
  strike: z.enum(['none', 'partial', 'full']).optional(),
  state: z.enum(['candidate', 'unrecognized', 'withdrawn']), candidates: z.array(candidate),
});
export const LedgerImportErrorSchema = z.object({
  rowNumber: z.int().nonnegative(), column: z.string(), code: z.string(), message: z.string(),
});
export const LedgerImportPreviewSchema = z.object({
  previewId: IdSchema,
  rows: z.array(z.object({
    rowNumber, hidden: z.boolean().default(false), match: z.enum(['none', 'duplicate', 'similar']).default('none'),
    data: z.object({
      recipientName: z.string(), teamName: z.string(), issuerName: z.string(), issuedOn: BusinessDateSchema,
      expiresOn: BusinessDateSchema, purpose: z.enum(['VISITOR', 'GUEST', 'GUEST_AND_LEADER']),
      cardCount: z.int32().positive(), headcount: z.null(), cardNumbers: z.tuple([]),
      returnedCount: z.int32().nonnegative(), needsReview: z.boolean(), remarks: z.string(),
    }).nullable(), rooms: z.array(roomToken),
  })).max(LedgerImportMaxRows),
  errors: z.array(LedgerImportErrorSchema),
});
export const LedgerImportCommitSchema = z.strictObject({
  rows: z.array(z.strictObject({ rowNumber, roomIds: z.array(IdSchema.toLowerCase()).max(500) })).min(1).max(LedgerImportMaxRows),
}).refine(input => new Set(input.rows.map(row => row.rowNumber)).size === input.rows.length,
  { path: ['rows'], message: '同一行只能确认一次。' })
  .refine(input => input.rows.every(row => new Set(row.roomIds).size === row.roomIds.length),
    { path: ['rows'], message: '同一行不能重复选择同一间房。' });
export const LedgerImportResultSchema = z.object({
  imported: z.int().nonnegative(), duplicates: z.int().nonnegative(), skipped: z.int().nonnegative(),
});
export type LedgerImportPreview = z.infer<typeof LedgerImportPreviewSchema>;
export type LedgerImportCommit = z.infer<typeof LedgerImportCommitSchema>;
