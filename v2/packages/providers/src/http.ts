import {parseProviderJson} from './json.js';
export type ProviderFetch=(url:URL,init:RequestInit)=>Promise<Response>;
export class ProviderFailure extends Error { constructor(readonly code:string){super(code);this.name='ProviderFailure';} }
const origins=new Set(['https://api.dingtalk.com','https://oapi.dingtalk.com','https://api.weixin.qq.com']);
/** Never include an upstream URL/body/error in a local error or log. No implicit retry. */
export class ProviderHttp {
 constructor(readonly fetcher:ProviderFetch=fetch,readonly timeoutMs=12000,readonly bodyLimit=1048576){
  if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000||!Number.isInteger(bodyLimit)||bodyLimit<1||bodyLimit>4194304)throw new ProviderFailure('PROVIDER_CONFIG_INVALID');
 }
 async json(url:URL,init:RequestInit={}):Promise<unknown>{
  if(!origins.has(url.origin)||url.username||url.password||url.hash)throw new ProviderFailure('PROVIDER_URL_INVALID');
  const controller=new AbortController();let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
  let timedOut=false;let rejectDeadline:(error:Error)=>void=()=>undefined;
  const deadline=new Promise<never>((_resolve,reject)=>{rejectDeadline=reject;});
  const abort=()=>{controller.abort();void reader?.cancel().catch(()=>undefined);rejectDeadline(new ProviderFailure(timedOut?'PROVIDER_TIMEOUT':'PROVIDER_CANCELLED'));};
  const timer=setTimeout(()=>{timedOut=true;abort();},this.timeoutMs);
  const parent=init.signal;parent?.addEventListener('abort',abort,{once:true});
  try{
   if(parent?.aborted)throw new ProviderFailure('PROVIDER_CANCELLED');
   return await Promise.race([deadline,(async()=>{
    const response=await this.fetcher(url,{...init,redirect:'error',signal:controller.signal});
    if(!response.ok||response.redirected)throw new ProviderFailure('PROVIDER_HTTP_FAILED');
    const length=response.headers.get('content-length');
    if(length!==null&&(!/^\d+$/.test(length)||Number(length)>this.bodyLimit))throw new ProviderFailure('PROVIDER_RESPONSE_TOO_LARGE');
    if(!response.body)throw new ProviderFailure('PROVIDER_RESPONSE_INVALID');
    reader=response.body.getReader();const chunks:Uint8Array[]=[];let bytes=0;
    for(;;){const result=await reader.read();if(result.done)break;bytes+=result.value.byteLength;if(bytes>this.bodyLimit)throw new ProviderFailure('PROVIDER_RESPONSE_TOO_LARGE');chunks.push(result.value);}
    const joined=new Uint8Array(bytes);let offset=0;for(const chunk of chunks){joined.set(chunk,offset);offset+=chunk.byteLength;}
    try{return parseProviderJson(new TextDecoder('utf-8',{fatal:true}).decode(joined));}catch{throw new ProviderFailure('PROVIDER_RESPONSE_INVALID');}
   })()]);
  }catch(error){if(timedOut)throw new ProviderFailure('PROVIDER_TIMEOUT');if(error instanceof ProviderFailure)throw error;throw new ProviderFailure('PROVIDER_HTTP_FAILED');}
  finally{clearTimeout(timer);parent?.removeEventListener('abort',abort);controller.abort();void reader?.cancel().catch(()=>undefined);}
 }
}
