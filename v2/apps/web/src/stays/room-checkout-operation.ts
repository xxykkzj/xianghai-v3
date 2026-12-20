import { RoomCheckoutOperationReceiptSchema, RoomCheckoutResponseSchema, IdSchema, ConfirmRoomCheckoutSchema, DispatchRoomCheckoutSchema } from '@hms/contracts';
import { useProtectedOperation } from '../reservations/operation';
import { useSession } from '../stores/session';
import type { RoomCheckoutIntent } from './room-checkout';
export function useRoomCheckoutOperation(roomId:string,recovered:(intent:RoomCheckoutIntent)=>Promise<void>) {
 const session=useSession();
 const operation=useProtectedOperation('room-lock-checkout:'+roomId,async body=>{await recovered(RoomCheckoutResponseSchema.parse(body).intent);},{url:key=>'/api/rooms/checkout-operations/'+key,schema:RoomCheckoutOperationReceiptSchema});
 async function write(input:unknown,intentId?:string) {
  if(operation.blocked.value||!session.has(intentId?'devices.commands':'reservations.manage'))return;
  const body=intentId?DispatchRoomCheckoutSchema.parse(input):ConfirmRoomCheckoutSchema.parse(input);
  const path='/api/rooms/'+IdSchema.parse(roomId)+(intentId?'/checkout-intents/'+IdSchema.parse(intentId)+'/dispatch':'/confirm-lock-checkout');
  await operation.run(path,body,RoomCheckoutResponseSchema);
 }
 return {operation,write};
}
