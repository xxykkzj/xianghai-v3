import {z} from 'zod';
import {VerifiedEmployeeSchema,ProviderDeliveryObservationSchema,type DingTalkIdentityProvider,type ApprovalProvider,type WorkNotificationProvider,type ProviderDeliveryObservation} from '@hms/contracts/server';
import {ProviderHttp,ProviderFailure,type ProviderFetch} from './http.js';
import {decodeApproval} from './approval-wire.js';
export interface DingTalkProviderConfig{scopeId:string;corpId:string;clientId:string;clientSecret:string;agentId:string;approvalTimeZone:'Asia/Shanghai'}
export interface ProviderOptions{fetch?:ProviderFetch;now?:()=>number;timeoutMs?:number}
const id=z.string().min(1).max(200),secret=z.string().min(1).max(4096),decimal=id.regex(/^[1-9]\d*$/).refine(value=>Number.isSafeInteger(Number(value)));
const configSchema=z.strictObject({scopeId:id,corpId:id,clientId:id,clientSecret:secret,agentId:decimal,approvalTimeZone:z.literal('Asia/Shanghai')});
const json=(body:unknown):RequestInit=>({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
function invalid(code='PROVIDER_RESPONSE_INVALID'):never{throw new ProviderFailure(code);}
function checked<T>(schema:z.ZodType<T>,value:unknown,code='PROVIDER_RESPONSE_INVALID'):T{const parsed=schema.safeParse(value);return parsed.success?parsed.data:invalid(code);}
function ok(raw:unknown){const response=checked(z.object({errcode:z.number().int(),result:z.unknown().optional()}),raw);if(response.errcode!==0)invalid('PROVIDER_REJECTED');return response.result;}
export function createDingTalkHttpProviders(config:DingTalkProviderConfig,options:ProviderOptions={}):{identity:DingTalkIdentityProvider;approvals:ApprovalProvider;notifications:WorkNotificationProvider}{
 const c=checked(configSchema,config,'PROVIDER_CONFIG_INVALID'),http=new ProviderHttp(options.fetch,options.timeoutMs),now=options.now??(()=>performance.now());
 let cached:{value:string;expiresAt:number}|undefined,pending:Promise<string>|undefined;
 function scope(value:string,agentId?:string){if(value!==c.scopeId||agentId!==undefined&&agentId!==c.agentId)invalid('PROVIDER_SCOPE_INVALID');}
 function accessToken():Promise<string>{
  if(cached&&cached.expiresAt>now())return Promise.resolve(cached.value);
  if(pending)return pending;
  const task=(async()=>{const result=checked(z.object({accessToken:secret,expireIn:z.number().int().min(1).max(86400)}),await http.json(new URL('https://api.dingtalk.com/v1.0/oauth2/accessToken'),json({appKey:c.clientId,appSecret:c.clientSecret})));cached={value:result.accessToken,expiresAt:now()+Math.max(0,result.expireIn-60)*1000};return result.accessToken;})();
  pending=task;void task.finally(()=>{if(pending===task)pending=undefined;}).catch(()=>undefined);return task;
 }
 async function modern(path:string,init:RequestInit){const token=await accessToken();return http.json(new URL('https://api.dingtalk.com'+path),{...init,headers:{...init.headers,'x-acs-dingtalk-access-token':token}});}
 async function oapi(path:string,body:unknown){const url=new URL('https://oapi.dingtalk.com'+path);url.searchParams.set('access_token',await accessToken());return http.json(url,json(body));}
 async function directory(userId:string){const result=checked(z.object({userid:id,unionid:id.optional(),name:z.string().min(1).max(100)}),ok(await oapi('/topapi/v2/user/get',{userid:userId,language:'zh_CN'})),'PROVIDER_IDENTITY_INVALID');if(result.userid!==userId)invalid('PROVIDER_IDENTITY_INVALID');return result;}
 async function exchange(input:{scopeId:string;code:string}){
  scope(input.scopeId);checked(secret,input.code,'PROVIDER_IDENTITY_INVALID');
  const token=checked(z.object({accessToken:secret,corpId:id}),await http.json(new URL('https://api.dingtalk.com/v1.0/oauth2/userAccessToken'),json({clientId:c.clientId,clientSecret:c.clientSecret,code:input.code,grantType:'authorization_code'})),'PROVIDER_IDENTITY_INVALID');
  if(token.corpId!==c.corpId)invalid('PROVIDER_IDENTITY_INVALID');
  const me=checked(z.object({unionId:id}),await http.json(new URL('https://api.dingtalk.com/v1.0/contact/users/me'),{headers:{'x-acs-dingtalk-access-token':token.accessToken}}),'PROVIDER_IDENTITY_INVALID');
  const corporate=checked(z.object({userid:id,contact_type:z.literal(0)}),ok(await oapi('/topapi/user/getbyunionid',{unionid:me.unionId})),'PROVIDER_IDENTITY_INVALID');
  const person=await directory(corporate.userid);if(person.unionid!==me.unionId)invalid('PROVIDER_IDENTITY_INVALID');
  return VerifiedEmployeeSchema.parse({corpId:c.corpId,userId:person.userid,displayName:person.name});
 }
 const identity:DingTalkIdentityProvider={exchangeH5SilentCode:exchange,async exchangePcOAuthCode(input){let redirect:URL;try{redirect=new URL(input.redirectUri);}catch{return invalid('PROVIDER_URL_INVALID');}if(redirect.protocol!=='https:'||redirect.username||redirect.password||redirect.hash)invalid('PROVIDER_URL_INVALID');return exchange(input);}};
 const approvals:ApprovalProvider={
  async getInstance(input){scope(input.scopeId);checked(id,input.instanceId);checked(id,input.templateId);
   const url=new URL('https://api.dingtalk.com/v1.0/workflow/processInstances');url.searchParams.set('processInstanceId',input.instanceId);
   const raw=await modern(url.pathname+url.search,{});const owner=checked(z.object({result:z.object({originatorUserId:id})}),raw).result.originatorUserId;
   const person=await directory(owner);
   return decodeApproval(raw,{...input,corpId:c.corpId,approvalTimeZone:c.approvalTimeZone},person.name);
  },
  async listInstances(input){scope(input.scopeId);checked(id,input.templateId);const from=checked(z.iso.datetime({offset:true}),input.from),to=checked(z.iso.datetime({offset:true}),input.to);if(Date.parse(from)>Date.parse(to))invalid();const cursor=input.cursor===null?0:Number(checked(z.string().regex(/^(0|[1-9]\d*)$/).refine(value=>Number.isSafeInteger(Number(value))),input.cursor));
   const raw=await oapi('/topapi/processinstance/listids',{process_code:input.templateId,start_time:Date.parse(from),end_time:Date.parse(to),size:10,cursor});
   const result=checked(z.object({list:z.array(id).max(10),next_cursor:z.number().int().nonnegative().safe().optional()}),ok(raw));
   if(new Set(result.list).size!==result.list.length||result.next_cursor!==undefined&&result.next_cursor<=cursor)invalid();
   return {instanceIds:result.list,nextCursor:result.next_cursor===undefined?null:String(result.next_cursor)};
  }
 };
 const notifications:WorkNotificationProvider={
  async send(input){scope(input.scopeId,input.agentId);checked(z.array(id.refine(value=>!value.includes(','))).min(1).max(100),input.recipientUserIds);checked(z.string().min(1).max(5000),input.text);if(new Set(input.recipientUserIds).size!==input.recipientUserIds.length)invalid();
   try{const raw=await oapi('/topapi/message/corpconversation/asyncsend_v2',{agent_id:Number(c.agentId),userid_list:input.recipientUserIds.join(','),to_all_user:false,msg:{msgtype:'text',text:{content:input.text}}});
    const result=checked(z.object({errcode:z.number().int(),task_id:z.number().int().positive().safe().optional()}),raw);
    if(result.errcode!==0)return {state:'REJECTED',safeCode:'DINGTALK_SEND_REJECTED',retryable:false};
    if(result.task_id===undefined)return {state:'UNKNOWN',safeCode:'DINGTALK_SEND_UNKNOWN'};
    return {state:'ACCEPTED',taskId:String(result.task_id)};
   }catch{return {state:'UNKNOWN',safeCode:'DINGTALK_SEND_UNKNOWN'};}
  },
  async query(input){scope(input.scopeId,input.agentId);checked(decimal,input.taskId);
   const body={agent_id:Number(c.agentId),task_id:Number(input.taskId)};
   const raw=checked(z.object({errcode:z.literal(0),progress:z.object({status:z.union([z.literal(0),z.literal(1),z.literal(2)]),progress_in_percent:z.number().min(0).max(100)})}),await oapi('/topapi/message/corpconversation/getsendprogress',body));
   if(raw.progress.status!==2)return {complete:false,recipients:[]};
   const response=checked(z.object({errcode:z.literal(0),send_result:z.object({read_user_id_list:z.array(id).max(100).optional(),unread_user_id_list:z.array(id).max(100).optional(),failed_user_id_list:z.array(id).max(100).optional(),invalid_user_id_list:z.array(id).max(100).optional(),forbidden_user_id_list:z.array(id).max(100).optional(),forbidden_list:z.array(z.object({userid:id})).max(100).optional()})}),await oapi('/topapi/message/corpconversation/getsendresult',body)).send_result;
   const recipients=new Map<string,ProviderDeliveryObservation['recipients'][number]>();
   const add=(ids:readonly string[],outcome:ProviderDeliveryObservation['recipients'][number]['outcome'],read:boolean|null,safeCode:string|null)=>{for(const userId of ids){const old=recipients.get(userId);if(old&&(old.outcome!==outcome||old.read!==read))recipients.set(userId,{userId,outcome:'UNKNOWN',read:null,safeCode:'DINGTALK_RESULT_CONFLICT'});else if(!old)recipients.set(userId,{userId,outcome,read,safeCode});}};
   add(response.read_user_id_list??[],'SUCCEEDED',true,null);add(response.unread_user_id_list??[],'SUCCEEDED',false,null);add(response.failed_user_id_list??[],'FAILED',null,'DINGTALK_DELIVERY_FAILED');add(response.invalid_user_id_list??[],'INVALID',null,'DINGTALK_RECIPIENT_INVALID');add([...(response.forbidden_user_id_list??[]),...(response.forbidden_list??[]).map(value=>value.userid)],'FORBIDDEN',null,'DINGTALK_RECIPIENT_FORBIDDEN');
   return checked(ProviderDeliveryObservationSchema,{complete:true,recipients:[...recipients.values()]});
  }
 };
 return {identity,approvals,notifications};
}
export function createWechatProvider(config:{appId:string;appSecret:string},options:ProviderOptions={}):{exchange(code:string):Promise<{appId:string;openid:string}>}{
 const c=checked(z.strictObject({appId:id,appSecret:secret}),config,'PROVIDER_CONFIG_INVALID'),http=new ProviderHttp(options.fetch,options.timeoutMs);
 return {async exchange(code){checked(secret,code,'PROVIDER_IDENTITY_INVALID');const url=new URL('https://api.weixin.qq.com/sns/jscode2session');url.search=new URLSearchParams({appid:c.appId,secret:c.appSecret,js_code:code,grant_type:'authorization_code'}).toString();const result=checked(z.object({errcode:z.literal(0).optional(),openid:id}),await http.json(url),'PROVIDER_IDENTITY_INVALID');return {appId:c.appId,openid:result.openid};}};
}
