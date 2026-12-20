import { z } from 'zod';
import { IdSchema } from './inventory.js';
import { IdentityDocumentSchema,PhoneSchema,personalText } from './reservations.js';
import { BlacklistImportErrorSchema } from './blacklists.js';
export const ProtectedBlacklistImportPayloadSchema=z.strictObject({rows:z.array(z.strictObject({id:IdSchema,rowNumber:z.number().int().min(2).max(10001),name:personalText(100),dharmaName:personalText(100).nullable(),phone:PhoneSchema.nullable(),reason:personalText(500),document:IdentityDocumentSchema.nullable()})).max(500),errors:z.array(BlacklistImportErrorSchema).max(3001)});
export type ProtectedBlacklistImportPayload=z.infer<typeof ProtectedBlacklistImportPayloadSchema>;
