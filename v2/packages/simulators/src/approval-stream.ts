import { ProviderApprovalEventSchema, type ApprovalStreamConnection, type ApprovalStreamProvider, type ProviderApprovalEvent } from '@hms/contracts/server';
/** Synthetic in-memory at-least-once transport. It performs no network or credential operations. */
export function createApprovalStreamSimulator(options:{disconnectFirst?:number;acknowledgementFailures?:number}={}){
 let disconnects=options.disconnectFirst??0,ackFailures=options.acknowledgementFailures??0,connections=0,acknowledged=0;
 if(![disconnects,ackFailures].every(n=>Number.isInteger(n)&&n>=0&&n<=100))throw new Error('SYNTHETIC_STREAM_CONFIG_INVALID');
 const entries:{event:ProviderApprovalEvent;acknowledged:boolean}[]=[],listeners=new Set<()=>void>(),active=new Set<object>();
 const notify=()=>{for(const wake of [...listeners])wake();};
 const provider:ApprovalStreamProvider={async connect({scopeId,signal}):Promise<ApprovalStreamConnection>{
  if(signal.aborted)throw new Error('SYNTHETIC_STREAM_STOPPED');connections++;const identity={};active.add(identity);let closed=false;
  const close=async()=>{closed=true;active.delete(identity);signal.removeEventListener('abort',onAbort);notify();};const onAbort=()=>{void close();};signal.addEventListener('abort',onAbort,{once:true});
  return{close,events:(async function*(){
   if(disconnects>0){disconnects--;throw new Error('SYNTHETIC_STREAM_DISCONNECTED');}
   while(!closed&&!signal.aborted){
    const entry=entries.find(item=>!item.acknowledged&&item.event.scopeId===scopeId);
    if(entry){yield{event:structuredClone(entry.event),ack:async()=>{if(closed||signal.aborted)throw new Error('SYNTHETIC_STREAM_STOPPED');if(ackFailures>0){ackFailures--;throw new Error('SYNTHETIC_STREAM_ACK_LOST');}if(!entry.acknowledged){entry.acknowledged=true;acknowledged++;}}};}
    else await new Promise<void>(resolve=>{const wake=()=>{listeners.delete(wake);resolve();};listeners.add(wake);});
   }
  })()};
 }};
 return{...provider,push(input:ProviderApprovalEvent){if(entries.length>=10000)throw new Error('SYNTHETIC_STREAM_LIMIT');entries.push({event:structuredClone(ProviderApprovalEventSchema.parse(input)),acknowledged:false});notify();},snapshot(){return{connections,activeConnections:active.size,acknowledged,pending:entries.length-acknowledged};}};
}
