/** Raw protected payloads are server-only; never export this module from the browser entry. */
import { z } from 'zod';
import { DraftMemberInputSchema, IdentityDocumentSchema, ReservationDraftInputSchema } from './reservations.js';
export const ProtectedDraftMemberSchema = DraftMemberInputSchema.omit({ document: true }).extend({ document: IdentityDocumentSchema.nullable() });
export const ProtectedDraftPayloadSchema = ReservationDraftInputSchema.omit({ members: true }).extend({
  members: z.array(ProtectedDraftMemberSchema).max(500).refine((members) => new Set(members.map((member) => member.id)).size === members.length, '名单成员编号不能重复。'),
});
export type ProtectedDraftPayload = z.infer<typeof ProtectedDraftPayloadSchema>;

import { TeamRosterImportRowSchema, TeamRosterImportStoredErrorsSchema } from './teams.js';
export const ProtectedTeamRosterImportRowSchema = TeamRosterImportRowSchema.omit({ document:true }).extend({document:IdentityDocumentSchema.nullable()});
export const ProtectedTeamRosterImportPayloadSchema = z.strictObject({ rows:z.array(ProtectedTeamRosterImportRowSchema).max(500), errors:TeamRosterImportStoredErrorsSchema });
export type ProtectedTeamRosterImportRow=z.infer<typeof ProtectedTeamRosterImportRowSchema>;
export type ProtectedTeamRosterImportPayload=z.infer<typeof ProtectedTeamRosterImportPayloadSchema>;

export * from './providers.js';
export * from './approval-protected.js';

export { ProtectedBlacklistImportPayloadSchema } from './protected-blacklist-import.js';
export type { ProtectedBlacklistImportPayload } from './protected-blacklist-import.js';
