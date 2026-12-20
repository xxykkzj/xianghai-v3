import type { WorkNotificationProvider, ProviderDeliveryObservation, ProviderNotificationSendResult } from '@hms/contracts/server';
type SendInput=Parameters<WorkNotificationProvider['send']>[0];type QueryInput=Parameters<WorkNotificationProvider['query']>[0];
/** No remote idempotency shortcut: every accepted send creates another task, including duplicates. */
export function createWorkNotificationSimulator(){
 const sends:SendInput[]=[];const queries:QueryInput[]=[];const tasks=new Map<string,readonly string[]>();
 const sendQueue:(ProviderNotificationSendResult|'THROW')[]=[];const queryQueue:(ProviderDeliveryObservation|'THROW')[]=[];
 return {
  queueSend(result:ProviderNotificationSendResult|'THROW'){sendQueue.push(structuredClone(result));},
  queueQuery(result:ProviderDeliveryObservation|'THROW'){queryQueue.push(structuredClone(result));},
  async send(input:SendInput):Promise<ProviderNotificationSendResult>{
   sends.push(structuredClone(input));const next=sendQueue.shift();if(next==='THROW')throw new Error('SYNTHETIC_NOTIFICATION_NETWORK_LOSS');
   const result=next??{state:'ACCEPTED' as const,taskId:`synthetic-task-${sends.length}`};if(result.state==='ACCEPTED')tasks.set(result.taskId,[...input.recipientUserIds]);return structuredClone(result);
  },
  async query(input:QueryInput):Promise<ProviderDeliveryObservation>{
   queries.push(structuredClone(input));const next=queryQueue.shift();if(next==='THROW')throw new Error('SYNTHETIC_NOTIFICATION_QUERY_FAILURE');
   if(next)return structuredClone(next);const users=tasks.get(input.taskId);if(!users)throw new Error('SYNTHETIC_NOTIFICATION_UNKNOWN_TASK');
   return {complete:true,recipients:users.map(userId=>({userId,outcome:'SUCCEEDED',read:false,safeCode:null}))};
  },
  submissions(){return structuredClone(sends);},queries(){return structuredClone(queries);},
 } satisfies WorkNotificationProvider & {queueSend:(result:ProviderNotificationSendResult|'THROW')=>void;queueQuery:(result:ProviderDeliveryObservation|'THROW')=>void;submissions:()=>SendInput[];queries:()=>QueryInput[]};
}
