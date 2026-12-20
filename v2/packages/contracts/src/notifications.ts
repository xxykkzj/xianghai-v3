import { z } from 'zod';
import { IdSchema, VersionSchema } from './inventory.js';
import { personalText } from './reservations.js';
import { apiErrorSchema, isSafeApiErrorMessage } from './errors.js';
export const NOTIFICATION_TOPICS=['CHECK_IN','CLEANING','MAINTENANCE','APPROVAL_ATTENTION','NO_SHOW','OVERDUE','RULE_FAILURE'] as const;
/** System references are validated structurally; UUID digit runs are not phone fields. */
export const SystemReservationReferenceSchema = z.string().max(39).refine(value => value.startsWith('XH-') && IdSchema.safeParse(value.slice(3)).success, '订单编号格式无效。');
export const NotificationBusinessReferenceSchema = z.string().min(1).max(200).refine(value =>
  IdSchema.safeParse(value).success || SystemReservationReferenceSchema.safeParse(value).success || (!value.startsWith('XH-') && personalText(200).safeParse(value).success), '通知业务编号格式无效。');
export const NotificationInternalLinkSchema = z.string().max(100).refine(value => {
  const match = /^\/(?:reservations|approvals|tasks|notifications)\/([^/]+)$/.exec(value);
  return match !== null && IdSchema.safeParse(match[1]).success;
}, '通知链接必须是允许的系统内记录路径。');
export const NotificationTopicSchema=z.enum(NOTIFICATION_TOPICS);
export const NotificationStateSchema=z.enum(['PENDING','SENT','FAILED','UNKNOWN','SKIPPED']);
export const NotificationPhaseSchema=z.enum(['UNPREPARED','READY','SUBMITTING','AWAITING_RESULT','COMPLETE']);
export const NOTIFICATION_TEMPLATE_VARIABLES=['reservationReference','roomNumber','ruleName','status','internalLink','maskedPhone'] as const;
export const NotificationTemplateTextSchema=personalText(2000).min(1).refine(text=>{
 const stripped=text.replace(/\{\{([A-Za-z][A-Za-z0-9]*)\}\}/g,(_match:string,key:string)=>(NOTIFICATION_TEMPLATE_VARIABLES as readonly string[]).includes(key)?'':'{');
 return !/[{}]/.test(stripped);
},'通知只能使用允许的安全变量。');
const count=z.number().int().nonnegative();
export const NotificationRecipientSchema=z.strictObject({staffId:IdSchema,outcome:z.enum(['UNSENT','ACCEPTED','SUCCEEDED','FAILED','INVALID','FORBIDDEN','UNKNOWN']),safeCode:z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/).nullable(),read:z.boolean().nullable()});
export const NotificationSchema=z.strictObject({id:IdSchema,version:VersionSchema,topic:NotificationTopicSchema.nullable(),state:NotificationStateSchema,phase:NotificationPhaseSchema,businessReference:NotificationBusinessReferenceSchema.nullable(),recipients:z.array(NotificationRecipientSchema).max(100).default([]),recipientCount:count,acceptedCount:count,succeededCount:count,failedCount:count,unknownCount:count,skippedCount:count,attemptCount:count,nextAttemptAt:z.iso.datetime({offset:true}).nullable(),lastSafeErrorCode:z.string().regex(/^[A-Z][A-Z0-9_]{1,79}$/).nullable(),createdAt:z.iso.datetime({offset:true}),updatedAt:z.iso.datetime({offset:true})});
export const NotificationsResponseSchema=z.strictObject({notifications:z.array(NotificationSchema).max(100),nextCursor:z.string().max(1000).nullable()});
export const NotificationResponseSchema=z.strictObject({notification:NotificationSchema});
export const RetryNotificationSchema=z.strictObject({expectedVersion:VersionSchema});
const recipients=z.array(IdSchema).max(100).refine(ids=>new Set(ids).size===ids.length,'通知接收员工不能重复。');
export const SaveNotificationSettingsSchema=z.strictObject({expectedVersion:z.number().int().nonnegative(),recipientStaffIds:recipients});
export const NotificationSettingsResponseSchema=z.strictObject({settings:z.strictObject({version:z.number().int().nonnegative(),recipientStaffIds:recipients,invalidRecipientStaffIds:recipients.default([])})});
export const NotificationTemplateSchema=z.strictObject({topic:NotificationTopicSchema,version:z.number().int().nonnegative(),enabled:z.boolean(),text:NotificationTemplateTextSchema});
export const SaveNotificationTemplateSchema=NotificationTemplateSchema.omit({topic:true,version:true}).extend({expectedVersion:z.number().int().nonnegative()});
export const NotificationTemplatesResponseSchema=z.strictObject({templates:z.array(NotificationTemplateSchema).max(NOTIFICATION_TOPICS.length)});
export const NotificationTemplateResponseSchema=z.strictObject({template:NotificationTemplateSchema});
export const PreviewNotificationTemplateSchema=z.strictObject({text:NotificationTemplateTextSchema});
export const NotificationPreviewResponseSchema=z.strictObject({text:personalText(4000)});
export const NotificationErrorSchema=apiErrorSchema.safeExtend({details:z.strictObject({notificationId:IdSchema.optional()}).optional()}).refine(value=>isSafeApiErrorMessage(value.code,value.message),'错误提示必须使用固定安全文案。');
export const NotificationOperationReceiptSchema=z.discriminatedUnion('state',[z.strictObject({state:z.literal('NOT_FOUND')}),z.strictObject({state:z.literal('COMPLETED'),status:z.number().int().min(200).max(599),body:z.union([NotificationResponseSchema,NotificationSettingsResponseSchema,NotificationTemplateResponseSchema,NotificationErrorSchema])})]);

export type NotificationRecipient=z.infer<typeof NotificationRecipientSchema>;
export type NotificationTopic=z.infer<typeof NotificationTopicSchema>;
export type NotificationState=z.infer<typeof NotificationStateSchema>;
export type NotificationPhase=z.infer<typeof NotificationPhaseSchema>;
export type NotificationTemplateText=z.infer<typeof NotificationTemplateTextSchema>;
export type Notification=z.infer<typeof NotificationSchema>;
export type NotificationsResponse=z.infer<typeof NotificationsResponseSchema>;
export type NotificationResponse=z.infer<typeof NotificationResponseSchema>;
export type RetryNotification=z.infer<typeof RetryNotificationSchema>;
export type SaveNotificationSettings=z.infer<typeof SaveNotificationSettingsSchema>;
export type NotificationSettingsResponse=z.infer<typeof NotificationSettingsResponseSchema>;
export type NotificationTemplate=z.infer<typeof NotificationTemplateSchema>;
export type SaveNotificationTemplate=z.infer<typeof SaveNotificationTemplateSchema>;
export type NotificationTemplatesResponse=z.infer<typeof NotificationTemplatesResponseSchema>;
export type NotificationTemplateResponse=z.infer<typeof NotificationTemplateResponseSchema>;
export type PreviewNotificationTemplate=z.infer<typeof PreviewNotificationTemplateSchema>;
export type NotificationPreviewResponse=z.infer<typeof NotificationPreviewResponseSchema>;
export type NotificationOperationReceipt=z.infer<typeof NotificationOperationReceiptSchema>;

export type NotificationError=z.infer<typeof NotificationErrorSchema>;
