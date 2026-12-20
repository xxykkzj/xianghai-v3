/** Validated server-only projections: invalid document values remain exclusively in the RAW revision. */
import { z } from 'zod';
import { BusinessDateSchema, DateRangeSchema, IdSchema } from './inventory.js';
import { DocumentTypeSchema, IdentityDocumentSchema, PersonGenderSchema, PhoneSchema, personalText } from './reservations.js';
import { ApprovalIssueSchema } from './approvals.js';
export const ApprovalRowIdentitySchema=z.strictObject({rowId:IdSchema,originalRowNumber:z.number().int().positive().max(1048576),sourceRowKey:z.string().min(1).max(200).nullable()});
export const ProtectedApprovalRowSchema=ApprovalRowIdentitySchema.extend({memberId:IdSchema.nullable(),name:personalText(100),gender:PersonGenderSchema.nullable(),phone:PhoneSchema.nullable(),document:IdentityDocumentSchema.nullable(),documentType:DocumentTypeSchema,documentStatus:z.enum(['ABSENT','VALID','INVALID'])}).refine(row=>(row.documentStatus==='VALID')===(row.document!==null),'只有已验证证件可进入标准化明文投影。');
export const ProtectedApprovalPayloadSchema=z.strictObject({teamName:personalText(200).optional(),approvalLink:z.string().max(2000).nullable().default(null),startDate:BusinessDateSchema.nullable(),lastNight:BusinessDateSchema.nullable(),declaredDuration:z.number().int().nonnegative().nullable(),referrer:personalText(100).nullable(),rows:z.array(ProtectedApprovalRowSchema).max(500).refine(rows=>new Set(rows.map(row=>row.rowId)).size===rows.length,'审批行编号不能重复。'),during:DateRangeSchema.nullable(),computedNights:z.number().int().positive().nullable(),issues:z.array(ApprovalIssueSchema).max(2008),canCreate:z.boolean()});
export type ApprovalRowIdentity=z.infer<typeof ApprovalRowIdentitySchema>;
export type ProtectedApprovalRow=z.infer<typeof ProtectedApprovalRowSchema>;
export type ProtectedApprovalPayload=z.infer<typeof ProtectedApprovalPayloadSchema>;
export type ProtectedApprovalParseResult=ProtectedApprovalPayload;
