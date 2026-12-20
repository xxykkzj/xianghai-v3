import { describe, expect, it } from 'vitest';
import { ApprovalIssueSchema, ApprovalCorrectionInputSchema, ApprovalMappingInputSchema } from '../src/approvals.js';
import { NotificationSchema, RetryNotificationSchema } from '../src/notifications.js';
import { DingTalkExchangeInputSchema, DingTalkExchangeResponseSchema } from '../src/dingtalk-auth.js';
import { capabilitiesForRoles, miniCapabilitiesForRoles } from '../src/capabilities.js';
const id = '00000000-0000-4000-8000-000000000001';
describe('strict DingTalk approval, notification and authentication boundaries', () => {
  it('[APR-04][APR-05] correction retains row identities and rejects client source pointers and raw issue messages', () => {
    const payload = {startDate:null,lastNight:null,declaredDuration:null,referrer:null,rows:[{rowId:id,name:'合成客人',gender:null,phone:null,document:{action:'KEEP'}}]};
    expect(ApprovalCorrectionInputSchema.safeParse(payload).success).toBe(true);
    expect(ApprovalCorrectionInputSchema.safeParse({...payload,rows:[{...payload.rows[0],originalRowNumber:7}]}).success).toBe(false);
    expect(ApprovalIssueSchema.safeParse({code:'APPROVAL_IDENTITY_INVALID',message:'provider raw secret',phase:'PARSE',severity:'BLOCKING',blocks:'CREATE',rowId:id,originalRowNumber:7,field:'document'}).success).toBe(false);
  });
  it('[APR-02] mapping is declarative and cannot execute a selector', () => {
    expect(ApprovalMappingInputSchema.safeParse({templateId:'synthetic',enabled:true,fields:{startDate:{key:'start'},lastNight:{key:'end'},duration:{key:'days'},table:{key:'people'}},columns:{name:{key:'name'},document:{key:'id'},gender:{key:'gender'},phone:{key:'phone'}},dateFormat:'YYYY-MM-DD',genderAliases:{male:['男'],female:['女']},referrerSource:'ACTUAL_SUBMITTER',documentType:'CN_ID'}).success).toBe(true);
  });
  it('[NTF-02] UNKNOWN is visible but no force-retry flag crosses contract', () => {
    expect(RetryNotificationSchema.safeParse({expectedVersion:1,force:true}).success).toBe(false);
    const dto={id,version:1,topic:null,state:'UNKNOWN',phase:'SUBMITTING',businessReference:'合成记录',recipientCount:1,acceptedCount:0,succeededCount:0,failedCount:0,unknownCount:1,skippedCount:0,attemptCount:1,nextAttemptAt:null,lastSafeErrorCode:'PROVIDER_UNKNOWN',createdAt:'2026-10-03T00:00:00Z',updatedAt:'2026-10-03T00:00:00Z'};
    expect(NotificationSchema.safeParse(dto).success).toBe(true);
    expect(NotificationSchema.safeParse({...dto,accessToken:'secret'}).success).toBe(false);
  });
  it('[IAM-01][IAM-02] login exchange cannot accept client scope/roles; approval and notification capabilities stay outside mini', () => {
    const input={challengeId:id,state:'s'.repeat(32),code:'synthetic-code'};
    expect(DingTalkExchangeInputSchema.safeParse(input).success).toBe(true);
    expect(DingTalkExchangeInputSchema.safeParse({...input,staffId:id}).success).toBe(false);
    expect(DingTalkExchangeResponseSchema.safeParse({state:'REAUTHENTICATE',message:'请重新发起钉钉登录。'}).success).toBe(true);
    expect(capabilitiesForRoles(['FRONT_DESK'])).toContain('approvals.manage');
    expect(capabilitiesForRoles(['FRONT_DESK'])).not.toContain('notifications.manage');
    expect(miniCapabilitiesForRoles(['ADMIN'])).not.toContain('approvals.read');
  });
});

it('[IAM-01][APR-04][NTF-02] business receipts reject usable credentials and raw error details', async()=>{
 const {ApprovalOperationReceiptSchema,NotificationOperationReceiptSchema,errorMessages,SaveReservationDraftSchema}=await import('../src/index.js');
 for(const schema of [ApprovalOperationReceiptSchema,NotificationOperationReceiptSchema]){
  const body={code:'VALIDATION_ERROR',message:errorMessages.VALIDATION_ERROR,requestId:id};
  expect(schema.safeParse({state:'COMPLETED',status:400,body}).success).toBe(true);
  expect(schema.safeParse({state:'COMPLETED',status:400,body:{...body,details:{code:'usable-auth-code'}}}).success).toBe(false);
  expect(schema.safeParse({state:'COMPLETED',status:400,body:{...body,message:'provider secret text'}}).success).toBe(false);
 }
 expect(SaveReservationDraftSchema.safeParse({expectedVersion:0,payload:{source:'FRONT_DESK',mode:'ROOM_BLOCK',team:null,during:{from:'2026-10-03',to:'2026-10-04'},contact:null,referrer:null,remarks:'',members:[]}}).success).toBe(true);
});
