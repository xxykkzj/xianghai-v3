import type {DingTalkConfig} from '@hms/contracts';
import {RequestFailure} from '../api';
export interface DingTalkCodeBridge{request(input:{clientId:string;corpId:string}):Promise<unknown>}
function unavailable(){return new RequestFailure('rejected','DINGTALK_HOST_UNAVAILABLE','当前环境无法发起钉钉登录，请在钉钉中打开或使用电脑扫码入口。');}
async function loadOfficialBridge():Promise<DingTalkCodeBridge>{
 await import('dingtalk-jsapi/entry/union');
 const {default:request}=await import('dingtalk-jsapi/api/union/requestAuthCode');
 return {request};
}
/** The native one-use code stays in memory. */
export async function requestDingTalkCode(config:DingTalkConfig,options:{load?:()=>Promise<DingTalkCodeBridge>;timeoutMs?:number}={}):Promise<string>{
 if(!config.configured||config.environment!=='CONFIGURED'||!config.flows.includes('H5_SILENT')||!config.clientId||!config.corpId)throw unavailable();
 const clientId=config.clientId,corpId=config.corpId,timeout=options.timeoutMs??15000;
 if(!Number.isInteger(timeout)||timeout<1||timeout>15000)throw unavailable();
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  const result=await Promise.race([(async()=>{const bridge=await(options.load??loadOfficialBridge)();return bridge.request({clientId,corpId});})(),new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(unavailable()),timeout);})]);
  if(typeof result!=='object'||result===null||!('code' in result)||typeof result.code!=='string'||result.code.length===0||result.code.length>4096)throw unavailable();
  return result.code;
 }catch{throw unavailable();}finally{clearTimeout(timer);}
}
