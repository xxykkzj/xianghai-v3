import { z } from 'zod';
import { DraftResponseSchema, StayOperationReceiptBodySchema, ReservationResponseSchema, AllocationPreviewResponseSchema } from './reservations.js';
import { StayPreviewResponseSchema, KeyCardsResponseSchema, StaySettingsResponseSchema, StayWorklistResponseSchema } from './stay-facts.js';
import { TeamCategoryResponseSchema } from './team-facts.js';
import { TeamRosterImportPreviewResponseSchema, TeamRosterImportCommitResponseSchema, TeamRoomAddResponseSchema } from './teams.js';
import { CardBatchResponseSchema } from './ledger.js';
import { apiErrorSchema } from './errors.js';
export const OperationReceiptSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('NOT_FOUND') }),
  z.strictObject({ state: z.literal('COMPLETED'), status: z.number().int().min(200).max(599), body: z.union([DraftResponseSchema, StayOperationReceiptBodySchema, ReservationResponseSchema, AllocationPreviewResponseSchema, StayPreviewResponseSchema, KeyCardsResponseSchema, StaySettingsResponseSchema, StayWorklistResponseSchema, TeamCategoryResponseSchema, TeamRosterImportPreviewResponseSchema, TeamRosterImportCommitResponseSchema, TeamRoomAddResponseSchema, CardBatchResponseSchema, apiErrorSchema]) }),
]);
