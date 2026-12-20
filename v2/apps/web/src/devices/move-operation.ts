import {DeviceMoveOperationReceiptSchema,DeviceMovePreparationResponseSchema,IdSchema,PrepareDeviceMoveSchema,ReissueDeviceMoveSchema,ReconcileDeviceMoveSchema,RecoverDeviceMoveCardSchema,type DeviceMovePreparation} from '@hms/contracts';
import {useProtectedOperation} from '../reservations/operation';
import {useSession} from '../stores/session';
export type MoveWriteTarget={kind:'PREPARE';reservationId:string;stayId:string}|{kind:'REISSUE'|'RECONCILE'|'RECOVER';id:string};
export function useDeviceMoveOperation(scope:string,recovered:(preparation:DeviceMovePreparation)=>Promise<void>){
 const session=useSession();
 const operation=useProtectedOperation('device-move:'+scope,async body=>{await recovered(DeviceMovePreparationResponseSchema.parse(body).preparation);},{url:key=>'/api/device-move-operations/'+key,schema:DeviceMoveOperationReceiptSchema});
 async function write(target:MoveWriteTarget,input:unknown){
  if(operation.blocked.value||!session.has('devices.commands')||!session.has('reservations.manage'))return;
  const body=target.kind==='PREPARE'?PrepareDeviceMoveSchema.parse(input):target.kind==='REISSUE'?ReissueDeviceMoveSchema.parse(input):target.kind==='RECOVER'?RecoverDeviceMoveCardSchema.parse(input):ReconcileDeviceMoveSchema.parse(input);
  const url=target.kind==='PREPARE'?'/api/reservations/'+IdSchema.parse(target.reservationId)+'/stays/'+IdSchema.parse(target.stayId)+'/device-move-preparations':'/api/device-move-preparations/'+IdSchema.parse(target.id)+(target.kind==='REISSUE'?'/commands':target.kind==='RECOVER'?'/recoveries':'/reconciliations');
  await operation.run(url,body,DeviceMovePreparationResponseSchema);
 }
 return{operation,write};
}
