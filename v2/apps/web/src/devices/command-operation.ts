import { getCurrentScope, onScopeDispose, shallowRef, watch } from 'vue';
import { CreateDeviceCommandSchema, DeviceCommandOperationReceiptSchema, IdSchema, ReconcileDeviceCommandSchema, StaffDeviceCommandResponseSchema, type StaffDeviceCommand } from '@hms/contracts';
import { useProtectedOperation } from '../reservations/operation';
import { useSession } from '../stores/session';
import { RequestFailure } from '../api';
export function useDeviceCommandOperation(scope:string,onCommand:(command:StaffDeviceCommand)=>Promise<void>) {
 const session=useSession(),latest=shallowRef<StaffDeviceCommand|null>(null),failure=shallowRef<RequestFailure|null>(null);
 const operation=useProtectedOperation('device-command:'+scope,async body=>{
  const result=StaffDeviceCommandResponseSchema.parse(body);latest.value=result.command;await onCommand(result.command);
 },{url:key=>'/api/device-commands/operations/'+key,schema:DeviceCommandOperationReceiptSchema});
 async function write(input:unknown,id?:string) {
  if(!session.has('devices.commands')||operation.blocked.value)return;failure.value=null;
  try {
   const body=id?ReconcileDeviceCommandSchema.parse(input):CreateDeviceCommandSchema.parse(input);
   const path=id?'/api/device-commands/'+IdSchema.parse(id)+'/reconciliations':'/api/device-commands';
   await operation.run(path,body,StaffDeviceCommandResponseSchema);
  }catch(error:unknown){failure.value=error instanceof RequestFailure?error:new RequestFailure('rejected','VALIDATION_ERROR','请核对桌位、操作对象、数量和明确确认，尚未提交。');}
 }
 function clear(){latest.value=null;failure.value=null;}
 watch(()=>session.epoch,clear);if(getCurrentScope())onScopeDispose(clear);
 return{operation,latest,failure,write,clear};
}
