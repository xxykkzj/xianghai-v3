import {parseProviderJson} from './json.js';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {ApprovalStreamProvider,ApprovalStreamDelivery} from '@hms/contracts/server';
import type {DingTalkProviderConfig,ProviderOptions} from './dingtalk.js';
import {ProviderHttp,ProviderFailure} from './http.js';
import {decodeApprovalEvent} from './approval-wire.js';
export interface StreamSocket extends EventTarget{readonly readyState:number;send(data:string):void;close(code?:number,reason?:string):void}
export interface StreamOptions extends ProviderOptions{socketFactory?:(url:string)=>StreamSocket;maxPending?:number;ackTimeoutMs?:number;idleTimeoutMs?:number}
/** Official EVENT/SYSTEM frame protocol; the API worker is the only reconnect owner. */
export function createDingTalkStream(config:DingTalkProviderConfig,options:StreamOptions={}):ApprovalStreamProvider{
 const http=new ProviderHttp(options.fetch,options.timeoutMs),factory=options.socketFactory??((url:string)=>new WebSocket(url));
 const maxPending=options.maxPending??100,ackTimeout=options.ackTimeoutMs??20000,idleTimeout=options.idleTimeoutMs??120000;
 if(!config.scopeId||!config.corpId||!config.clientId||!config.clientSecret||!Number.isInteger(maxPending)||maxPending<1||maxPending>100||!Number.isInteger(ackTimeout)||ackTimeout<1||ackTimeout>30000||!Number.isInteger(idleTimeout)||idleTimeout<1||idleTimeout>300000)throw new ProviderFailure('PROVIDER_CONFIG_INVALID');
 return {async connect({scopeId,signal}){
  if(scopeId!==config.scopeId)throw new ProviderFailure('PROVIDER_SCOPE_INVALID');
  if(signal.aborted)throw new ProviderFailure('PROVIDER_CANCELLED');
  // EVENT's documented gateway subscription is '*'. The independent app must enable only instance events in its console.
  const raw=await http.json(new URL('https://api.dingtalk.com/v1.0/gateway/connections/open'),{method:'POST',headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify({clientId:config.clientId,clientSecret:config.clientSecret,ua:'xianghai-hms-v2',subscriptions:[{type:'EVENT',topic:'*'}]}),signal});
  const endpoint=z.object({endpoint:z.string().max(2048),ticket:z.string().min(1).max(4096)}).safeParse(raw);
  if(!endpoint.success)throw new ProviderFailure('PROVIDER_RESPONSE_INVALID');
  let url:URL;try{url=new URL(endpoint.data.endpoint);}catch{throw new ProviderFailure('PROVIDER_URL_INVALID');}
  if(url.protocol!=='wss:'||!url.hostname.endsWith('.dingtalk.com')||url.port&&url.port!=='443'||url.username||url.password||url.hash||url.search)throw new ProviderFailure('PROVIDER_URL_INVALID');
  url.searchParams.set('ticket',endpoint.data.ticket);
  if(signal.aborted)throw new ProviderFailure('PROVIDER_CANCELLED');
  let socket:StreamSocket;try{socket=factory(url.href);}catch{throw new ProviderFailure('PROVIDER_STREAM_CLOSED');}
  let closed=false,opened=false,failure:ProviderFailure|undefined,idle:ReturnType<typeof setTimeout>|undefined;
  const queue:ApprovalStreamDelivery[]=[],waiters:{resolve:(value:IteratorResult<ApprovalStreamDelivery>)=>void;reject:(error:ProviderFailure)=>void}[]=[];
  const pending=new Map<string,{digest:string;timer:ReturnType<typeof setTimeout>}>(),completed=new Map<string,string>();
  let resolveOpen:()=>void=()=>undefined,rejectOpen:(error:ProviderFailure)=>void=()=>undefined;
  const opening=new Promise<void>((resolve,reject)=>{resolveOpen=resolve;rejectOpen=reject;});
  const connectTimer=setTimeout(()=>finish('PROVIDER_TIMEOUT'),options.timeoutMs??12000);
  function send(messageId:string,status:'SUCCESS'|'LATER'){
   if(closed||socket.readyState!==1)throw new ProviderFailure('PROVIDER_STREAM_CLOSED');
   try{socket.send(JSON.stringify({code:200,headers:{contentType:'application/json',messageId},message:'OK',data:JSON.stringify({status})}));}catch{throw new ProviderFailure('PROVIDER_STREAM_CLOSED');}
  }
  function finish(code='PROVIDER_STREAM_CLOSED'){
   if(closed)return;
   for(const [messageId,item] of pending){clearTimeout(item.timer);try{send(messageId,'LATER');}catch{/* Connection may already be gone; no success ACK is sent. */}}
   pending.clear();queue.splice(0);closed=true;failure=new ProviderFailure(code);clearTimeout(connectTimer);clearTimeout(idle);signal.removeEventListener('abort',onAbort);
   socket.removeEventListener('open',onOpen);socket.removeEventListener('message',onMessage);socket.removeEventListener('close',onClose);socket.removeEventListener('error',onError);
   try{socket.close();}catch{/* Never surface transport errors containing a ticket. */}
   rejectOpen(failure);for(const waiter of waiters.splice(0))waiter.reject(failure);
  }
  function refreshIdle(){clearTimeout(idle);idle=setTimeout(()=>finish('PROVIDER_TIMEOUT'),idleTimeout);}
  function onOpen(){if(closed)return;opened=true;clearTimeout(connectTimer);refreshIdle();resolveOpen();}
  function onClose(){finish();}function onError(){finish();}function onAbort(){finish('PROVIDER_CANCELLED');}
  function onMessage(event:Event){
   if(closed||!opened)return;
   try{
    const text=(event as Event & {data?:unknown}).data;
    if(typeof text!=='string'||Buffer.byteLength(text)>1048576)throw new ProviderFailure('PROVIDER_STREAM_INVALID');
    const frame=z.object({type:z.enum(['SYSTEM','EVENT']),headers:z.record(z.string(),z.string()),data:z.string().max(1048576)}).parse(parseProviderJson(text));refreshIdle();
    if(frame.type==='SYSTEM'){
     if(frame.headers.topic==='ping'||frame.headers.topic==='disconnect')socket.send(JSON.stringify({code:200,headers:frame.headers,message:'OK',data:frame.data}));
     if(frame.headers.topic==='disconnect')finish();
     return;
    }
    const messageId=z.string().min(1).max(200).parse(frame.headers.messageId),digest=createHash('sha256').update(text).digest('hex');
    const prior=completed.get(messageId);if(prior){if(prior!==digest)throw new ProviderFailure('PROVIDER_STREAM_INVALID');send(messageId,'SUCCESS');return;}
    const current=pending.get(messageId);if(current){if(current.digest!==digest)throw new ProviderFailure('PROVIDER_STREAM_INVALID');return;}
    if(pending.size>=maxPending){send(messageId,'LATER');return;}
    let approval:ApprovalStreamDelivery['event'];try{approval=decodeApprovalEvent(frame,config);}catch{send(messageId,'LATER');throw new ProviderFailure('PROVIDER_STREAM_INVALID');}
    const timer=setTimeout(()=>finish('PROVIDER_STREAM_ACK_EXPIRED'),ackTimeout);pending.set(messageId,{digest,timer});
    const delivery:ApprovalStreamDelivery={event:approval,async ack(){
     if(closed||signal.aborted)throw new ProviderFailure('PROVIDER_STREAM_CLOSED');
     if(completed.has(messageId))return;
     const entry=pending.get(messageId);if(!entry)throw new ProviderFailure('PROVIDER_STREAM_CLOSED');
     send(messageId,'SUCCESS');clearTimeout(entry.timer);pending.delete(messageId);completed.set(messageId,digest);
     if(completed.size>1000)completed.delete(completed.keys().next().value!);
    }};
    const waiter=waiters.shift();if(waiter)waiter.resolve({done:false,value:delivery});else queue.push(delivery);
   }catch{finish('PROVIDER_STREAM_INVALID');}
  }
  socket.addEventListener('open',onOpen);socket.addEventListener('close',onClose);socket.addEventListener('error',onError);socket.addEventListener('message',onMessage);signal.addEventListener('abort',onAbort,{once:true});
  if(signal.aborted)onAbort();else if(socket.readyState===1)onOpen();
  await opening;
  const events:AsyncIterable<ApprovalStreamDelivery>={[Symbol.asyncIterator](){return{next(){if(failure)return Promise.reject(failure);const item=queue.shift();if(item)return Promise.resolve({done:false as const,value:item});return new Promise<IteratorResult<ApprovalStreamDelivery>>((resolve,reject)=>waiters.push({resolve,reject}));},async return(){finish();return {done:true as const,value:undefined};}};}};
  return {events,async close(){finish();}};
 }};
}
