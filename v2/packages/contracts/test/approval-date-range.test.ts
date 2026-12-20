import { describe, expect, it } from 'vitest';
import { ApprovalMappingInputSchema, ApprovalIssueSchema, ApprovalErrorSchema, ApprovalOperationReceiptSchema, APPROVAL_ISSUE_MESSAGES } from '../src/approvals.js';
import { NotificationErrorSchema } from '../src/notifications.js';
import { createApiError } from '../src/errors.js';
import { ProviderApprovalCellSchema, ProviderApprovalFieldSchema } from '../src/providers.js';

const mapping={templateId:'synthetic-range',enabled:true,fields:{startDate:{key:'start'},lastNight:{label:'最后住宿晚'},duration:{key:'days'},table:{key:'people'}},columns:{name:{key:'name'},document:null,gender:{key:'gender'},phone:null},dateFormat:'YYYY-MM-DD',genderAliases:{male:['男'],female:['女']},referrerSource:'ACTUAL_SUBMITTER',documentType:'CN_ID'};
const field={key:'lodging',label:'入住区间',componentType:'DDDateRangeField'};
describe('APR-05 strict date-source contracts',()=>{
 it('[APR-05] preserves old separate mappings and accepts one exclusive range selector without guessed indices',()=>{
  expect(ApprovalMappingInputSchema.parse(mapping)).toEqual(mapping);
  const range={...mapping,fields:{dateRange:{label:'入住区间'},table:{key:'people'}}};
  expect(ApprovalMappingInputSchema.parse(range)).toEqual(range);
  for(const fields of [{...range.fields,startDate:{key:'start'}},{...mapping.fields,dateRange:{key:'lodging'}},{dateRange:{key:'lodging'},duration:{key:'days'},table:{key:'people'}},{dateRange:{key:'lodging',index:0},table:{key:'people'}},{dateRange:{key:'lodging',label:'入住区间'},table:{key:'people'}}])expect(ApprovalMappingInputSchema.safeParse({...mapping,fields}).success).toBe(false);
 });
 it('[APR-05][IDC-04] accepts bounded top-level scalar ranges without widening roster cells or arbitrary objects',()=>{
  for(const value of [['2025-10-09','2025-10-10','2'],['2025-10-09','2025-10-10'],['2025-10-09','2025-10-10',2]])expect(ProviderApprovalFieldSchema.safeParse({...field,value}).success).toBe(true);
  for(const value of [['2025-10-09','2025-10-10','2','extra'],[{secret:'not-a-table-row'}],[['2025-10-09']]])expect(ProviderApprovalFieldSchema.safeParse({...field,value}).success).toBe(false);
  expect(ProviderApprovalCellSchema.safeParse({...field,value:['2025-10-09','2025-10-10','2']}).success).toBe(false);
 });
});

const historicalDurations=[
 {code:'DURATION_MISSING',message:'未填写住宿时长，按开始日期和最后住宿的一晚计算。'},
 {code:'DURATION_INVALID',message:'手填住宿时长无效，仍按有效住宿日期计算。'},
 {code:'DURATION_MISMATCH',message:'手填住宿时长与日期不一致，请核对；订单按日期计算。'},
] as const;
it.each(historicalDurations)('[APR-04][APR-05][OPS-04] exact historical $code survives persisted issues and safe error receipts unchanged',({code,message})=>{
 const issue={code,message,phase:'PARSE',severity:'WARNING',blocks:'NONE',rowId:null,originalRowNumber:null,field:'duration'};
 expect(ApprovalIssueSchema.parse(issue)).toEqual(issue);
 expect(ApprovalIssueSchema.safeParse({...issue,message:APPROVAL_ISSUE_MESSAGES[code]}).success).toBe(true);
 const error={code,message,requestId:'00000000-0000-4000-8000-000000000123'};
 for(const schema of [ApprovalErrorSchema,NotificationErrorSchema])expect(schema.parse(error)).toEqual(error);
 const receipt={state:'COMPLETED',status:409,body:error};
 expect(ApprovalOperationReceiptSchema.parse(receipt)).toEqual(receipt);
 for(const unsafe of [message+'raw-secret',historicalDurations.find(entry=>entry.code!==code)!.message]){
  expect(ApprovalIssueSchema.safeParse({...issue,message:unsafe}).success).toBe(false);
  for(const schema of [ApprovalErrorSchema,NotificationErrorSchema])expect(schema.safeParse({...error,message:unsafe}).success).toBe(false);
 }
 expect(ApprovalIssueSchema.safeParse({...issue,code:'APPROVAL_DATE_INVALID'}).success).toBe(false);
 expect(ApprovalErrorSchema.safeParse({...error,code:'INTERNAL_ERROR'}).success).toBe(false);
 expect(createApiError(code,error.requestId).message).toBe(APPROVAL_ISSUE_MESSAGES[code]);
 expect(createApiError(code,error.requestId).message).not.toBe(message);
});
