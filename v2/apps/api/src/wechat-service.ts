import { createHmac } from 'node:crypto';
import { ApiFailure } from './errors.js';
export interface WechatProvider { exchange(code:string):Promise<{appId:string;openid:string}> }
export interface WechatConfiguration { appId:string; hmacKey:Buffer; provider:WechatProvider }
export function wechatServices(config:WechatConfiguration|undefined) {
  if(!config)return null;
  if(!config.appId.trim()||config.appId.length>100||config.hmacKey.length<32||config.hmacKey.length>256)throw new Error('WECHAT_CONFIG_INVALID');
  const key=Buffer.from(config.hmacKey);
  return {appId:config.appId, fingerprint:(purpose:'openid'|'code'|'invitation',value:string)=>createHmac('sha256',key).update(JSON.stringify(['hms-wechat-v1',config.appId,purpose,value])).digest('hex'),
    exchange:async(code:string)=>{try{const result=await config.provider.exchange(code);if(result.appId!==config.appId||!result.openid||result.openid.length>256)throw new Error('PROVIDER_IDENTITY_INVALID');return result;}catch{throw new ApiFailure(401,'WECHAT_CODE_INVALID');}}};
}
