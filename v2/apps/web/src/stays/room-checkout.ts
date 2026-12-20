import { ConfirmRoomCheckoutSchema, DispatchRoomCheckoutSchema, RoomCheckoutPreviewSchema, RoomCheckoutImpactSchema, type RoomCheckoutIntentSchema } from '@hms/contracts';
import { RequestFailure } from '../api';
export type RoomCheckoutPreview = ReturnType<typeof RoomCheckoutPreviewSchema.parse>;
export type RoomCheckoutIntent = ReturnType<typeof RoomCheckoutIntentSchema.parse>;
export const roomCheckoutLabels: Record<RoomCheckoutIntent['state'], string> = {
 WAITING_DESK:'待选择桌位', WAITING_DEVICE:'待设备就绪', BACKFILL_REVIEW:'补记离店，待人工核对', PENDING:'已排队，尚未执行', CLAIMED:'设备执行中', UNKNOWN:'结果未知，请先核对', FAILED:'设备退房失败', COMPLETED:'整房门锁退房已确认', CANCELLED:'已取消',
};
export function canConfirmRoomCheckout(preview:RoomCheckoutPreview):boolean {return !preview.occupied && !preview.blocked;}
export function canDispatchRoomCheckout(preview:RoomCheckoutPreview,intent:RoomCheckoutIntent):boolean {
 return canConfirmRoomCheckout(preview)&&intent.roomId===preview.roomId&&intent.occurrenceKind==='NOW'&&(['WAITING_DESK','WAITING_DEVICE'].includes(intent.state)||(intent.state==='CANCELLED'&&intent.retryable&&!intent.replacementIntentId));
}
export function prepareRoomCheckout(preview:RoomCheckoutPreview,confirmed:boolean,reason:string) {
 if(!canConfirmRoomCheckout(preview))throw new Error('房间仍有在住人员或设备执行结果待核对，不能确认整房退房。');
 if(!confirmed)throw new Error('请明确确认已经在必达软件实际完成整房退房。');
 return ConfirmRoomCheckoutSchema.parse({snapshot:preview.snapshot,confirmedPerformed:true,reason,impactConfirmation:{snapshot:preview.impact.snapshot,confirmed:true}});
}
export function prepareRoomCheckoutDispatch(preview:RoomCheckoutPreview,intent:RoomCheckoutIntent,deskId:string,confirmed:boolean) {
 if(!canDispatchRoomCheckout(preview,intent))throw new Error('当前待办不能排队；请核对房间当前入住和设备结果。');
 if(!confirmed)throw new Error('请明确确认本次整房退房的房间和桌位。');
 return DispatchRoomCheckoutSchema.parse({expectedVersion:intent.version,deskId,impactConfirmation:{snapshot:preview.impact.snapshot,confirmed:true}});
}
/** Only the exact stale-room contract can replace the facts awaiting a new explicit confirmation. */
export function staleRoomCheckout(error:RequestFailure|null,roomId:string):RoomCheckoutPreview|null {
 if(error?.kind!=='rejected'||error.httpStatus!==409||error.code!=='STALE_VERSION')return null;
 const result=RoomCheckoutPreviewSchema.safeParse(error.details?.['roomCheckout']);
 return result.success&&result.data.roomId===roomId?result.data:null;
}

/** A rejected impact snapshot may update only its own room; a timeout is never permission to retry. */
export function changedRoomCheckoutImpact(error:RequestFailure|null|undefined,roomId:string) {
 if(error?.kind!=='rejected'||error.httpStatus!==409||!['ROOM_CHECKOUT_CONFIRMATION_REQUIRED','ROOM_CHECKOUT_CONFIRMATION_STALE'].includes(error.code)||error.details?.['roomId']!==roomId)return null;
 const parsed=RoomCheckoutImpactSchema.safeParse(error.details?.['impact']);
 return parsed.success?parsed.data:null;
}
