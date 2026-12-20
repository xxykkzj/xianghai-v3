import { z } from 'zod';
import * as account from './accounts.js';
const ref = (name: string) => ({ $ref: '#/components/schemas/'+name });
const response = (name: string) => ({ description:'账号操作结果；不返回密码或身份密钥。',content:{'application/json':{schema:ref(name)}} });
function route(operationId:string,capability:string|null,output:string,input?:string,created=false,pathId=false) {
  const parameters: object[] = pathId ? [{name:'id',in:'path',required:true,schema:{type:'string',format:'uuid'}}] : [];
  if(input || operationId==='accountLogoutAll') {
    parameters.push({$ref:'#/components/parameters/Origin'},{$ref:'#/components/parameters/'+(capability?'IdempotencyKey':'UuidIdempotencyKey')});
    if(capability) parameters.push({$ref:'#/components/parameters/CsrfToken'});
  }
  return { operationId,tags:['IAM-01','IAM-04'],...(capability?{'x-capability':capability}:{'x-audience':'WEB_AUTH'}),security:capability?[{SessionCookie:[],CsrfCookie:[]}]:[],parameters,
    ...(input?{requestBody:{required:true,content:{'application/json':{schema:ref(input)}}}}:{}),
    responses:{[created?'201':'200']:response(output),'400':response('ApiError'),'401':response('ApiError'),'403':response('ApiError'),'404':response('ApiError'),'409':response('ApiError'),'429':response('ApiError'),'503':response('ApiError')} };
}
export const accountPaths = {
  '/api/auth/password/config':{get:route('accountPasswordConfig',null,'AccountConfig')},
  '/api/auth/password/login':{post:route('accountPasswordLogin',null,'Session','AccountLogin',true)},
  '/api/account':{get:route('accountProfile','session.read','AccountProfile')},
  '/api/account/name':{put:route('accountName','session.read','AccountOk','AccountProfileMutation')},
  '/api/account/password':{put:route('accountPasswordChange','session.read','AccountOk','AccountPasswordMutation')},
  '/api/account/sessions':{get:route('accountSessions','session.read','AccountSessions')},
  '/api/account/logout-all':{post:route('accountLogoutAll','session.read','AccountOk')},
  '/api/accounts':{get:route('accountList','staff.read','AccountList'),post:route('accountCreate','staff.manage','AccountOk','AccountCreate',true)},
  '/api/accounts/{id}/name':{put:route('accountAdminName','staff.manage','AccountOk','AccountProfileMutation',false,true)},
  '/api/accounts/{id}/password':{put:route('accountAdminPassword','staff.manage','AccountOk','AccountAdminPassword',false,true)},
};
export const accountSchemas = Object.fromEntries(Object.entries(account).filter(([name])=>name.endsWith('Schema')).map(([name,schema])=>{
  const value=z.toJSONSchema(schema as z.ZodType,{target:'draft-2020-12'});delete value.$schema;return [name.replace(/Schema$/u,''),value];
}));
