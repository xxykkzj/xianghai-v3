import type { ApprovalStreamConnection, ApprovalStreamProvider } from '@hms/contracts/server';
import type { Runtime } from './runtime.js';
import { requireApprovals } from './approval-common.js';
import { acceptApprovalEvent } from './approval-processing.js';
/** Started only when the deployment supplies a stream adapter. */
export function startApprovalStream(runtime:Runtime,options:{provider?:ApprovalStreamProvider;reconnectDelayMs?:number}={}){
 const config=requireApprovals(runtime),provider=options.provider??config.stream;if(!provider)throw new Error('APPROVAL_STREAM_NOT_CONFIGURED');
 const delay=options.reconnectDelayMs??1000;if(!Number.isInteger(delay)||delay<10||delay>30000)throw new Error('APPROVAL_STREAM_DELAY_INVALID');
 const abort=new AbortController();let connection:ApprovalStreamConnection|undefined,connected=false,reconnects=0,accepted=0,acknowledged=0,lastError:string|null=null;
 async function sleep(ms:number){if(abort.signal.aborted)return;await new Promise<void>(resolve=>{const done=()=>{clearTimeout(timer);abort.signal.removeEventListener('abort',done);resolve();};const timer=setTimeout(done,ms);abort.signal.addEventListener('abort',done,{once:true});});}
 const done=(async()=>{
  let failures=0;
  while(!abort.signal.aborted){
   try{
    connection=await provider.connect({scopeId:config.scopeId,signal:abort.signal});connected=true;
    for await(const delivery of connection.events){
     if(abort.signal.aborted)break;
     // ACK only follows a committed encrypted receipt and jobs, or a committed metadata-only ignore decision.
     await acceptApprovalEvent(runtime,delivery.event);accepted++;
     if(abort.signal.aborted)break;
     await delivery.ack();acknowledged++;failures=0;lastError=null;
    }
   }catch{if(!abort.signal.aborted){lastError='APPROVAL_STREAM_RETRY';failures=Math.min(failures+1,5);}}
   finally{connected=false;try{await connection?.close();}catch{if(!abort.signal.aborted)lastError='APPROVAL_STREAM_RETRY';}connection=undefined;}
   if(!abort.signal.aborted){reconnects++;await sleep(Math.min(delay*2**failures,30000));}
  }
 })();
 return{async stop(){abort.abort();try{await connection?.close();}finally{await done;}},status(){return{connected,reconnects,accepted,acknowledged,lastError,stopped:abort.signal.aborted};}};
}
