import { z } from 'zod';
import * as approvals from './approvals.js';
import * as notifications from './notifications.js';
import * as auth from './dingtalk-auth.js';
function jsonSchema(schema:z.ZodType){const doc=z.toJSONSchema(schema,{target:'draft-2020-12'});delete doc.$schema;return doc;}
const ref=(name:string)=>({$ref:`#/components/schemas/${name}`});
const response=(name:string,description:string)=>({description,content:{'application/json':{schema:ref(name)}}});
const security=[{SessionCookie:[],CsrfCookie:[]}];
const id=(name:string)=>({name,in:'path',required:true,schema:{type:'string',format:'uuid'}});
const origin={$ref:'#/components/parameters/Origin'};
const key={$ref:'#/components/parameters/UuidIdempotencyKey'};
const csrf={$ref:'#/components/parameters/CsrfToken'};
const failures=(schema:string)=>Object.fromEntries(['400','401','403','404','409','413','500','503'].map(status=>[status,response(schema,'固定中文错误及安全问题定位；不含供应商原始响应或凭据。')]));
function read(operationId:string,capability:string,output:string,error:string,parameters:object[]=[]){return {operationId,tags:capability.startsWith('notification')?['NTF-01','NTF-02','IAM-02']:['APR-01','APR-04','APR-05','IAM-02'],'x-audience':'WEB','x-capability':capability,security,parameters,responses:{'200':response(output,'当前岗位范围内的安全投影。'),...failures(error)}};}
function write(operationId:string,capability:string,input:string,output:string,error:string,parameters:object[]=[],status='200',additionalSuccessStatuses:string[]=[]){
 return {...read(operationId,capability,output,error,parameters),parameters:[...parameters,origin,csrf,key],requestBody:{required:true,content:{'application/json':{schema:ref(input)}}},responses:{[status]:response(output,'版本与权限重新校验后保存；原键回执只含安全投影。'),...Object.fromEntries(additionalSuccessStatuses.map(code=>[code,response(output,'已存在的同一安全结果，不重复创建。')])),...failures(error)}};
}
const pagination=[{name:'cursor',in:'query',required:false,schema:{type:'string',format:'uuid'}},{name:'limit',in:'query',required:false,schema:{type:'integer',minimum:1,maximum:100}}];
const approvalRead='approvals.read';const approvalManage='approvals.manage';const notificationManage='notifications.manage';
function authWrite(operationId:string,input:string,output:string,replay=false){return {operationId,tags:['IAM-01','IAM-04'],'x-audience':'WEB_AUTH',security:[],parameters:[origin,key],requestBody:{required:true,content:{'application/json':{schema:ref(input)}}},responses:{'201':response(output,'仅首次返回一次性状态或会话；Set-Cookie 由服务器发放。'),...(replay?{'200':response(output,'交换重放要求重新登录，不重发会话凭据。')}:{}),...failures('ApiError')},description:'同源校验、浏览器绑定挑战与 UUID 防重放；code/state/token/CSRF 不保存进业务回执。H5 静默 code 与 PC OAuth code 不能混用。'};}
export const dingTalkPaths={
 '/api/auth/dingtalk/config':{get:{operationId:'readDingTalkConfig',tags:['IAM-01'],security:[],responses:{'200':response('DingTalkConfig','公开非敏感配置；不含 AppSecret 或访问令牌。')}}},
 '/api/auth/dingtalk/challenges':{post:authWrite('createDingTalkChallenge','DingTalkChallengeInput','DingTalkChallengeResponse')},
 '/api/auth/dingtalk/exchange':{post:authWrite('exchangeDingTalkCode','DingTalkExchangeInput','DingTalkExchangeResponse',true)},
 '/api/approvals':{get:read('listApprovals',approvalRead,'ApprovalsResponse','ApprovalError',[...pagination,{name:'state',in:'query',required:false,description:'省略时排除 IGNORED；显式 state=IGNORED 才列出已忽略审批。',schema:jsonSchema(approvals.ApprovalProcessingStateSchema)},{name:'needsAttention',in:'query',required:false,schema:{type:'boolean'}}])},
 '/api/approvals/operations/{key}':{get:{...read('readApprovalReceipt',approvalRead,'ApprovalOperationReceipt','ApprovalError',[id('key')]),description:'仅当前 actor 的安全回执；再次核验原操作能力，NOT_FOUND 不证明写操作未开始。'}},
 '/api/approvals/{id}':{get:read('readApproval',approvalRead,'ApprovalResponse','ApprovalError',[id('id')])},
 '/api/approvals/{id}/correction-drafts':{post:write('createApprovalCorrection',approvalManage,'CreateApprovalCorrection','ApprovalCorrectionResponse','ApprovalError',[id('id')],'201',['200'])},
 '/api/approval-correction-drafts/{draftId}':{get:read('readApprovalCorrection',approvalManage,'ApprovalCorrectionResponse','ApprovalError',[id('draftId')]),put:write('saveApprovalCorrection',approvalManage,'SaveApprovalCorrection','ApprovalCorrectionResponse','ApprovalError',[id('draftId')])},
 '/api/approvals/{id}/retry':{post:{...write('retryApproval',approvalManage,'ApprovalRetry','ApprovalResponse','ApprovalError',[id('id')],'202'),description:'重新核验当前启用映射。因未接入模板而忽略的实例须先配置映射，再通过补拉恢复；普通重试不采集其原文。'}},
 '/api/approvals/{id}/closure':{post:write('setApprovalClosure',approvalManage,'ApprovalClosure','ApprovalResponse','ApprovalError',[id('id')])},
 '/api/approvals/{id}/ignore':{post:write('ignoreApproval',approvalManage,'ApprovalIgnore','ApprovalResponse','ApprovalError',[id('id')])},
 '/api/approval-stream-status':{get:read('readApprovalStreamStatus','approval.mappings.manage','ApprovalStreamStatus','ApprovalError')},
 '/api/approval-mappings':{get:read('listApprovalMappings','approval.mappings.manage','ApprovalMappingsResponse','ApprovalError')},
 '/api/approval-mappings/{id}':{put:write('saveApprovalMapping','approval.mappings.manage','SaveApprovalMapping','ApprovalMappingResponse','ApprovalError',[id('id')])},
 '/api/approval-backfills':{post:{...write('createApprovalBackfill','approval.backfill.manage','CreateApprovalBackfill','ApprovalBackfillResponse','ApprovalError',[],'202'),description:'仅扫描启用的模板；可恢复此前按模板忽略的实例。重复补拉只更新收件箱，已拒绝、已撤销或人工忽略的历史不会自动复活。'}},
 '/api/approval-backfills/{id}':{get:read('readApprovalBackfill','approval.backfill.manage','ApprovalBackfillResponse','ApprovalError',[id('id')])},
 '/api/notifications':{get:read('listNotifications',notificationManage,'NotificationsResponse','NotificationError',[...pagination,{name:'state',in:'query',required:false,schema:jsonSchema(notifications.NotificationStateSchema)}])},
 '/api/notifications/{id}':{get:read('readNotification',notificationManage,'NotificationResponse','NotificationError',[id('id')])},
 '/api/notifications/{id}/retry':{post:{...write('retryNotification',notificationManage,'RetryNotification','NotificationResponse','NotificationError',[id('id')]),description:'仅重试明确失败的原目标子集，并重新核验当前岗位；UNKNOWN/SENT/SKIPPED 不可普通重发。已成功收件人不会重复发送。'}},
 '/api/notifications/operations/{key}':{get:read('readNotificationReceipt',notificationManage,'NotificationOperationReceipt','NotificationError',[id('key')])},
 '/api/notification-settings':{get:read('readNotificationSettings',notificationManage,'NotificationSettingsResponse','NotificationError'),put:write('saveNotificationSettings',notificationManage,'SaveNotificationSettings','NotificationSettingsResponse','NotificationError')},
 '/api/notification-templates':{get:read('listNotificationTemplates',notificationManage,'NotificationTemplatesResponse','NotificationError')},
 '/api/notification-templates/{topic}':{put:write('saveNotificationTemplate',notificationManage,'SaveNotificationTemplate','NotificationTemplateResponse','NotificationError',[{name:'topic',in:'path',required:true,schema:jsonSchema(notifications.NotificationTopicSchema)}])},
 '/api/notification-templates/{topic}/preview':{post:write('previewNotificationTemplate',notificationManage,'PreviewNotificationTemplate','NotificationPreviewResponse','NotificationError',[{name:'topic',in:'path',required:true,schema:jsonSchema(notifications.NotificationTopicSchema)}])},
};
export const dingTalkSchemas=Object.fromEntries(Object.entries({...approvals,...notifications,...auth}).flatMap(([name,value])=>name.endsWith('Schema')&&value instanceof z.ZodType?[[name.slice(0,-6),jsonSchema(value)]]:[]));
