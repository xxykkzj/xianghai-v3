import { z } from 'zod';
import { BusinessDateSchema, DateRangeSchema, IdSchema, VersionSchema } from './inventory.js';
import { DocumentActionSchema, DocumentTypeSchema, PersonGenderSchema, PhoneSchema, ProtectedDocumentSchema, personalText } from './reservations.js';
import { apiErrorSchema, isHistoricalApprovalMessage, isSafeApiErrorMessage } from './errors.js';

export const APPROVAL_ISSUE_MESSAGES = {
  APPROVAL_FIELD_MISSING:'审批缺少必要字段，请补全标出的内容。',
  APPROVAL_FIELD_AMBIGUOUS:'审批字段有多个匹配项，请管理员核对字段映射。',
  APPROVAL_DATE_INVALID:'请填写有效的住宿开始日期和最后住宿的一晚。',
  APPROVAL_DATE_ORDER:'最后住宿的一晚不能早于开始日期。',
  APPROVAL_DATE_OVERFLOW:'离店日期超出支持范围，请修改最后住宿的一晚。',
  APPROVAL_GENDER_MISSING:'请补全此行性别，不能根据姓名或证件自动代填。',
  APPROVAL_IDENTITY_DUPLICATE:'此证件在审批名单中重复，请核对或移除重复行。',
  APPROVAL_IDENTITY_INVALID:'此行证件校验未通过，请核对、重填或明确清空。',
  APPROVAL_DOCUMENT_GENDER_MISMATCH:'此行性别与有效身份证不符，请核对后修改。',
  APPROVAL_NAME_INVALID:'请补全此行姓名，不要在姓名中填写证件号或电话。',
  APPROVAL_PERSONAL_TEXT_INVALID:'姓名或推荐人包含本次已知证件号码，已隐藏该字段；请只在专用证件栏保留号码并重新核对。',
  APPROVAL_PHONE_INVALID:'此行联系电话格式不正确，请核对或清空。',
  APPROVAL_ROSTER_LIMIT:'审批名单不能超过500人，请拆分后重新处理。',
  APPROVAL_ROSTER_EMPTY:'审批名单为空，请补充住宿人员。',
  APPROVAL_TEMPLATE_IGNORED:'此审批模板未启用住宿映射，已保留记录供核对。',
  APPROVAL_ALREADY_CREATED:'此审批已生成订单，请打开已有订单。',
  APPROVAL_REVOKED:'来源审批已撤销，请核对在用房卡。',
  APPROVAL_DRAFT_STALE:'审批来源或映射已改变，请重新建立修正草稿。',
  APPROVAL_PAYLOAD_LIMIT:'审批内容超过安全处理上限，请拆分或联系管理员。',
  APPROVAL_DETAILS_UNAVAILABLE:'暂时无法读取审批详情，请稍后重试并核对处理结果。',
  DURATION_MISSING:'审批未提供住宿时长，按开始日期和最后住宿的一晚计算。',
  DURATION_INVALID:'审批住宿时长无效，仍按有效住宿日期计算。',
  DURATION_MISMATCH:'审批住宿时长与日期不一致，请核对。',
  BLACKLIST_MATCH:'此行有黑名单匹配，订单可建立，分房前须按权限核对处理。',
  ROOM_SHORTAGE:'暂无足够合适房间，订单已保留，请稍后安排。',
  SOURCE_REVOKED:'来源审批已撤销，请核对已有订单；系统未自动释放住宿。',
} as const;
export const ApprovalIssueCodeSchema = z.enum(Object.keys(APPROVAL_ISSUE_MESSAGES) as [keyof typeof APPROVAL_ISSUE_MESSAGES, ...(keyof typeof APPROVAL_ISSUE_MESSAGES)[]]);
export const ApprovalFieldSchema = z.enum(['startDate','lastNight','duration','name','document','gender','phone','referrer','template']);
export const ApprovalIssueSchema = z.strictObject({
  code:ApprovalIssueCodeSchema, message:z.string().min(1).max(200), phase:z.enum(['FETCH','PARSE','CREATE','RECOMMEND','SOURCE']),
  severity:z.enum(['WARNING','BLOCKING']), blocks:z.enum(['CREATE','ASSIGN_MEMBER','NONE']), rowId:IdSchema.nullable(),
  originalRowNumber:z.number().int().positive().max(1048576).nullable(), field:ApprovalFieldSchema.nullable(),
}).refine(issue=>issue.message===APPROVAL_ISSUE_MESSAGES[issue.code]||isHistoricalApprovalMessage(issue.code,issue.message), '审批问题必须使用固定安全提示。');
export const ApprovalProcessingStateSchema=z.enum(['RECEIVED','PROCESSING','NEEDS_ACTION','CREATED','IGNORED','REVOKED']);
export const ApprovalSourceViewSchema=z.strictObject({state:z.enum(['UNKNOWN','RUNNING','AGREED','REFUSED','REVOKED']),revokedAt:z.iso.datetime({offset:true}).nullable()});
export const ApprovalRowViewSchema=z.strictObject({rowId:IdSchema,originalRowNumber:z.number().int().positive(),memberId:IdSchema.nullable(),name:personalText(100),gender:PersonGenderSchema.nullable(),phone:PhoneSchema.nullable(),document:ProtectedDocumentSchema});
export const ApprovalActionSchema=z.enum(['CORRECT','REGISTER','RETRY_FETCH','RETRY_PARSE','IGNORE','OPEN_RESERVATION','CLOSE','REOPEN']);
export const ApprovalSummarySchema=z.strictObject({
 closedAt:z.iso.datetime({offset:true}).nullable().optional(),
 progress:z.strictObject({registered:z.int().nonnegative().nullable(),total:z.int().nonnegative().nullable(),remaining:z.int().nonnegative().nullable()}).optional(),
 id:IdSchema,version:VersionSchema,instanceReference:z.string().min(1).max(200),templateId:z.string().min(1).max(200),source:ApprovalSourceViewSchema,
 processingState:ApprovalProcessingStateSchema,needsAttention:z.boolean(),reservation:z.strictObject({id:IdSchema,reference:z.string().min(1).max(100)}).nullable(),
 receivedAt:z.iso.datetime({offset:true}),updatedAt:z.iso.datetime({offset:true}),issueCounts:z.strictObject({warning:z.number().int().nonnegative(),blocking:z.number().int().nonnegative()}),allowedActions:z.array(ApprovalActionSchema).max(7),
}).refine(value=>value.processingState!=='CREATED'||value.reservation!==null,'已建单审批必须保留订单关联。');
export const ApprovalAttemptSchema=z.strictObject({id:IdSchema,phase:z.enum(['FETCH','PARSE','CREATE','RECOMMEND','SOURCE']),outcome:z.enum(['SUCCEEDED','FAILED','SKIPPED']),safeCode:z.string().regex(/^[A-Z][A-Z0-9_]{1,79}$/).nullable(),occurredAt:z.iso.datetime({offset:true})});
export const ApprovalDetailSchema=ApprovalSummarySchema.safeExtend({
 registration:z.strictObject({
  recipientName:personalText(100),teamName:personalText(200),arrivalOn:BusinessDateSchema.nullable(),
  departureOn:BusinessDateSchema.nullable(),expiresOn:BusinessDateSchema.nullable(),
 }).optional(),
 batches:z.array(z.strictObject({id:IdSchema,recipientName:personalText(100),headcount:z.int().positive().nullable(),cardCount:z.int().positive(),returnedCount:z.int().nonnegative(),issuedAt:z.iso.datetime(),expiresOn:BusinessDateSchema})).optional(),
 mappingVersion:VersionSchema.nullable(),parsed:z.strictObject({during:DateRangeSchema,computedNights:z.number().int().positive(),declaredDuration:z.number().int().nonnegative().nullable(),referrer:personalText(100).nullable(),approvalLink:z.url().max(2000).refine(value=>new URL(value).protocol==='https:','审批链接必须使用 HTTPS。').nullable()}).nullable(),
 rows:z.array(ApprovalRowViewSchema).max(500),issues:z.array(ApprovalIssueSchema).max(2008),attempts:z.array(ApprovalAttemptSchema).max(100),
});
export const ApprovalsResponseSchema=z.strictObject({pendingCount:z.int().nonnegative(),approvals:z.array(ApprovalSummarySchema).max(100),nextCursor:z.string().max(1000).nullable()});
export const ApprovalResponseSchema=z.strictObject({approval:ApprovalDetailSchema});
export const ApprovalCorrectionRowInputSchema=z.strictObject({rowId:IdSchema,name:personalText(100),gender:PersonGenderSchema.nullable(),phone:PhoneSchema.nullable(),document:DocumentActionSchema});
const CorrectionFields={startDate:BusinessDateSchema.nullable(),lastNight:BusinessDateSchema.nullable(),declaredDuration:z.number().int().nonnegative().max(3650000).nullable(),referrer:personalText(100).nullable()};
export const ApprovalCorrectionInputSchema=z.strictObject({...CorrectionFields,rows:z.array(ApprovalCorrectionRowInputSchema).max(500).refine(rows=>new Set(rows.map(row=>row.rowId)).size===rows.length,'审批行编号不能重复。')});
export const ApprovalCorrectionViewSchema=z.strictObject({...CorrectionFields,rows:z.array(ApprovalRowViewSchema).max(500)});
export const CreateApprovalCorrectionSchema=z.strictObject({draftId:IdSchema,expectedInboxVersion:VersionSchema});
export const SaveApprovalCorrectionSchema=z.strictObject({expectedInboxVersion:VersionSchema,expectedDraftVersion:VersionSchema,payload:ApprovalCorrectionInputSchema});
export const ApprovalCorrectionResponseSchema=z.strictObject({draft:z.strictObject({id:IdSchema,version:VersionSchema,inboxId:IdSchema,inboxVersion:VersionSchema,sourceRevisionId:IdSchema,mappingVersion:VersionSchema,payload:ApprovalCorrectionViewSchema}),issues:z.array(ApprovalIssueSchema).max(2008),canCreate:z.boolean()});
export const ApprovalRetrySchema=z.strictObject({expectedVersion:VersionSchema,phase:z.enum(['FETCH','PARSE'])});
export const ApprovalClosureSchema=z.strictObject({expectedVersion:VersionSchema,closed:z.boolean(),note:personalText(500).optional()});
export const ApprovalIgnoreSchema=z.strictObject({expectedVersion:VersionSchema,reason:personalText(500).min(1)});
export const ApprovalSelectorSchema=z.strictObject({key:z.string().min(1).max(200).optional(),label:personalText(100).min(1).optional()}).refine(value=>(value.key===undefined)!==(value.label===undefined),'映射必须且只能指定一个字段编号或名称。');
/** Existing separately mapped fields remain valid without a migration or added discriminator. */
export const ApprovalSeparateFieldsSchema=z.strictObject({startDate:ApprovalSelectorSchema,lastNight:ApprovalSelectorSchema,duration:ApprovalSelectorSchema.nullable(),table:ApprovalSelectorSchema});
/** The range value is [start date, last occupied night, optional declared duration]. */
export const ApprovalRangeFieldsSchema=z.strictObject({dateRange:ApprovalSelectorSchema,table:ApprovalSelectorSchema});
export const ApprovalMappingFieldsSchema=z.union([ApprovalSeparateFieldsSchema,ApprovalRangeFieldsSchema]);
export const ApprovalMappingInputSchema=z.strictObject({
 templateId:z.string().min(1).max(200),enabled:z.boolean(),fields:ApprovalMappingFieldsSchema,
 columns:z.strictObject({name:ApprovalSelectorSchema,document:ApprovalSelectorSchema.nullable(),gender:ApprovalSelectorSchema,phone:ApprovalSelectorSchema.nullable()}),dateFormat:z.literal('YYYY-MM-DD'),
 genderAliases:z.strictObject({male:z.array(z.string().trim().min(1).max(30)).min(1).max(20),female:z.array(z.string().trim().min(1).max(30)).min(1).max(20)}).refine(value=>new Set([...value.male,...value.female]).size===value.male.length+value.female.length,'性别映射值不能重复或交叉。'),
 referrerSource:z.enum(['ACTUAL_SUBMITTER','ON_BEHALF_SUBJECT']),onBehalfSubjectName:ApprovalSelectorSchema.nullable().optional(),documentType:DocumentTypeSchema,
});
export const ApprovalMappingSchema=ApprovalMappingInputSchema.extend({id:IdSchema,version:VersionSchema});
export const SaveApprovalMappingSchema=z.strictObject({expectedVersion:z.number().int().nonnegative(),mapping:ApprovalMappingInputSchema});
export const ApprovalMappingResponseSchema=z.strictObject({mapping:ApprovalMappingSchema});
export const ApprovalStreamStatusSchema = z.strictObject({
  state: z.enum(['UNCONFIGURED', 'CONNECTED', 'FAILED']),
  reason: z.string().min(1).max(100).nullable(),
  lastEventAt: z.iso.datetime().nullable(),
});
export type ApprovalStreamStatus = z.infer<typeof ApprovalStreamStatusSchema>;
export const ApprovalMappingsResponseSchema=z.strictObject({mappings:z.array(ApprovalMappingSchema).max(100)});
export const CreateApprovalBackfillSchema=z.strictObject({from:z.iso.datetime({offset:true}),to:z.iso.datetime({offset:true})}).refine(value=>Date.parse(value.to)>Date.parse(value.from)&&Date.parse(value.to)-Date.parse(value.from)<=31*86400000,'补漏区间必须大于零且不超过31天。');
export const ApprovalBackfillSchema=z.strictObject({id:IdSchema,from:z.iso.datetime({offset:true}),to:z.iso.datetime({offset:true}),state:z.enum(['PENDING','RUNNING','COMPLETED','FAILED']),scanned:z.number().int().nonnegative(),accepted:z.number().int().nonnegative(),safeCode:z.string().regex(/^[A-Z][A-Z0-9_]{1,79}$/).nullable(),createdAt:z.iso.datetime({offset:true}),completedAt:z.iso.datetime({offset:true}).nullable()});
export const ApprovalBackfillResponseSchema=z.strictObject({backfill:ApprovalBackfillSchema});
export const ApprovalErrorSchema=apiErrorSchema.safeExtend({details:z.strictObject({approvalId:IdSchema.optional(),draftId:IdSchema.optional(),issues:z.array(ApprovalIssueSchema).max(2008).optional()}).optional()}).refine(value=>isSafeApiErrorMessage(value.code,value.message),'错误提示必须使用固定安全文案。');
export const ApprovalOperationReceiptSchema=z.discriminatedUnion('state',[z.strictObject({state:z.literal('NOT_FOUND')}),z.strictObject({state:z.literal('COMPLETED'),status:z.number().int().min(200).max(599),body:z.union([ApprovalResponseSchema,ApprovalCorrectionResponseSchema,ApprovalMappingResponseSchema,ApprovalBackfillResponseSchema,ApprovalErrorSchema])})]);

export type ApprovalIssueCode=z.infer<typeof ApprovalIssueCodeSchema>;
export type ApprovalField=z.infer<typeof ApprovalFieldSchema>;
export type ApprovalIssue=z.infer<typeof ApprovalIssueSchema>;
export type ApprovalProcessingState=z.infer<typeof ApprovalProcessingStateSchema>;
export type ApprovalSourceView=z.infer<typeof ApprovalSourceViewSchema>;
export type ApprovalRowView=z.infer<typeof ApprovalRowViewSchema>;
export type ApprovalAction=z.infer<typeof ApprovalActionSchema>;
export type ApprovalSummary=z.infer<typeof ApprovalSummarySchema>;
export type ApprovalAttempt=z.infer<typeof ApprovalAttemptSchema>;
export type ApprovalDetail=z.infer<typeof ApprovalDetailSchema>;
export type ApprovalsResponse=z.infer<typeof ApprovalsResponseSchema>;
export type ApprovalResponse=z.infer<typeof ApprovalResponseSchema>;
export type ApprovalCorrectionRowInput=z.infer<typeof ApprovalCorrectionRowInputSchema>;
export type ApprovalCorrectionInput=z.infer<typeof ApprovalCorrectionInputSchema>;
export type ApprovalCorrectionView=z.infer<typeof ApprovalCorrectionViewSchema>;
export type CreateApprovalCorrection=z.infer<typeof CreateApprovalCorrectionSchema>;
export type SaveApprovalCorrection=z.infer<typeof SaveApprovalCorrectionSchema>;
export type ApprovalCorrectionResponse=z.infer<typeof ApprovalCorrectionResponseSchema>;
export type ApprovalRetry=z.infer<typeof ApprovalRetrySchema>;
export type ApprovalClosure=z.infer<typeof ApprovalClosureSchema>;
export type ApprovalIgnore=z.infer<typeof ApprovalIgnoreSchema>;
export type ApprovalSelector=z.infer<typeof ApprovalSelectorSchema>;
export type ApprovalSeparateFields=z.infer<typeof ApprovalSeparateFieldsSchema>;
export type ApprovalRangeFields=z.infer<typeof ApprovalRangeFieldsSchema>;
export type ApprovalMappingFields=z.infer<typeof ApprovalMappingFieldsSchema>;
export type ApprovalMappingInput=z.infer<typeof ApprovalMappingInputSchema>;
export type ApprovalMapping=z.infer<typeof ApprovalMappingSchema>;
export type SaveApprovalMapping=z.infer<typeof SaveApprovalMappingSchema>;
export type ApprovalMappingResponse=z.infer<typeof ApprovalMappingResponseSchema>;
export type ApprovalMappingsResponse=z.infer<typeof ApprovalMappingsResponseSchema>;
export type CreateApprovalBackfill=z.infer<typeof CreateApprovalBackfillSchema>;
export type ApprovalBackfill=z.infer<typeof ApprovalBackfillSchema>;
export type ApprovalBackfillResponse=z.infer<typeof ApprovalBackfillResponseSchema>;
export type ApprovalOperationReceipt=z.infer<typeof ApprovalOperationReceiptSchema>;

export type ApprovalError=z.infer<typeof ApprovalErrorSchema>;
