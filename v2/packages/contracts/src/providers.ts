/** Provider ports carry sensitive source material. Export only through @hms/contracts/server. */
import { z } from 'zod';
const externalId=z.string().min(1).max(200);
const scalar=z.union([z.string().max(100000),z.number().finite(),z.boolean(),z.null()]);
export const ProviderApprovalCellSchema=z.strictObject({key:externalId,label:z.string().max(200),componentType:z.string().max(100),value:scalar});
export const ProviderApprovalTableRowSchema=z.strictObject({sourceRowKey:externalId.nullable(),originalRowNumber:z.number().int().positive().max(1048576),cells:z.array(ProviderApprovalCellSchema).max(100)});
export const ProviderApprovalTableValueSchema=z.array(ProviderApprovalTableRowSchema).max(1000);
// Only top-level fields accept range arrays. Roster cells remain scalar; dates are validated by the configured parser.
export const ProviderApprovalDateRangeValueSchema=z.array(scalar).max(3);
export const ProviderApprovalFieldSchema=ProviderApprovalCellSchema.omit({value:true}).extend({value:z.union([scalar,ProviderApprovalTableValueSchema,ProviderApprovalDateRangeValueSchema])});
export const ProviderApprovalActionSchema=z.enum(['START','AGREE','REFUSE','REVOKE','OTHER']);
export const VerifiedEmployeeSchema=z.strictObject({corpId:externalId,userId:externalId,displayName:z.string().min(1).max(100)});
export const ProviderApprovalPersonSchema=z.strictObject({userId:externalId.nullable(),name:z.string().max(100)});
export const ProviderApprovalEventSchema=z.strictObject({scopeId:externalId,eventId:externalId,messageId:externalId,instanceId:externalId,templateId:externalId,approvalLink:z.string().max(2000).nullable().optional(),corpId:externalId.nullable().optional(),action:ProviderApprovalActionSchema,occurredAt:z.iso.datetime({offset:true}),raw:z.unknown()});
/** finalAction is the current process-instance result, never the action of one approver/event. */
export const ProviderApprovalFormSchema=z.strictObject({instanceId:externalId,templateId:externalId,approvalLink:z.string().max(2000).nullable().optional(),corpId:externalId.nullable().optional(),finalAction:ProviderApprovalActionSchema,submittedAt:z.iso.datetime({offset:true}),submitter:ProviderApprovalPersonSchema,onBehalfSubject:ProviderApprovalPersonSchema.nullable(),fields:z.array(ProviderApprovalFieldSchema).max(200),raw:z.unknown()});
const safeCode=z.string().regex(/^[A-Z][A-Z0-9_]{1,79}$/);
export const ProviderNotificationSendResultSchema=z.discriminatedUnion('state',[z.strictObject({state:z.literal('ACCEPTED'),taskId:externalId}),z.strictObject({state:z.literal('REJECTED'),safeCode,retryable:z.boolean()}),z.strictObject({state:z.literal('UNKNOWN'),safeCode})]);
export const ProviderDeliveryObservationSchema=z.strictObject({complete:z.boolean(),recipients:z.array(z.strictObject({userId:externalId,outcome:z.enum(['SUCCEEDED','FAILED','INVALID','FORBIDDEN','UNKNOWN']),read:z.boolean().nullable(),safeCode:safeCode.nullable()})).max(100)});
export type VerifiedEmployee=z.infer<typeof VerifiedEmployeeSchema>;
export type ProviderApprovalCell=z.infer<typeof ProviderApprovalCellSchema>;
export type ProviderApprovalTableRow=z.infer<typeof ProviderApprovalTableRowSchema>;
export type ProviderApprovalField=z.infer<typeof ProviderApprovalFieldSchema>;
export type ProviderApprovalAction=z.infer<typeof ProviderApprovalActionSchema>;
export type ProviderApprovalEvent=z.infer<typeof ProviderApprovalEventSchema>;
export type ProviderApprovalForm=z.infer<typeof ProviderApprovalFormSchema>;
export type ProviderNotificationSendResult=z.infer<typeof ProviderNotificationSendResultSchema>;
export type ProviderDeliveryObservation=z.infer<typeof ProviderDeliveryObservationSchema>;
export interface DingTalkIdentityProvider {
 exchangeH5SilentCode(input:{scopeId:string;code:string}):Promise<VerifiedEmployee>;
 exchangePcOAuthCode(input:{scopeId:string;code:string;redirectUri:string}):Promise<VerifiedEmployee>;
}
export interface ApprovalProvider {
 getInstance(input:{scopeId:string;instanceId:string;templateId:string}):Promise<ProviderApprovalForm>;
 listInstances(input:{scopeId:string;templateId:string;from:string;to:string;cursor:string|null}):Promise<{instanceIds:readonly string[];nextCursor:string|null}>;
}
export interface ApprovalEventConsumer { accept(input:ProviderApprovalEvent):Promise<{durable:true;inboxId:string}> }
export interface WorkNotificationProvider {
 send(input:{scopeId:string;agentId:string;recipientUserIds:readonly string[];text:string}):Promise<ProviderNotificationSendResult>;
 query(input:{scopeId:string;agentId:string;taskId:string}):Promise<ProviderDeliveryObservation>;
}

/** Server-only verified stream adapter. ACK is called only after the local receipt commits. */
export interface ApprovalStreamDelivery { readonly event:ProviderApprovalEvent; ack():Promise<void> }
export interface ApprovalStreamConnection { readonly events:AsyncIterable<ApprovalStreamDelivery>; close():Promise<void> }
export interface ApprovalStreamProvider { connect(input:{scopeId:string;signal:AbortSignal}):Promise<ApprovalStreamConnection> }
