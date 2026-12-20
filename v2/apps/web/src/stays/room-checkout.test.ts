import {expect,it} from 'vitest';
import {RoomCheckoutPreviewSchema,RoomCheckoutIntentSchema} from '@hms/contracts';
import {RequestFailure} from '../api';
import {canDispatchRoomCheckout,prepareRoomCheckout,prepareRoomCheckoutDispatch,staleRoomCheckout,changedRoomCheckoutImpact} from './room-checkout';
const id='00000000-0000-4000-8000-000000000001',other='00000000-0000-4000-8000-000000000002';
const preview=RoomCheckoutPreviewSchema.parse({roomId:id,roomNumber:'合成房',buildingName:'合成东楼',snapshot:'a'.repeat(64),impact:{snapshot:'b'.repeat(64),otherStayCardCount:1,unboundCardCount:1},occupied:false,blocked:false,cards:[],unboundCards:[],unresolvedIssueCommandIds:[]});
const intent=RoomCheckoutIntentSchema.parse({id:other,roomId:id,version:3,sourceEventId:null,previousIntentId:null,replacementIntentId:null,retryable:false,occurrenceKind:'NOW',deskId:null,commandId:null,state:'WAITING_DESK',createdAt:'2026-10-03T00:00:00Z',completedAt:null,cancelledAt:null,completionKind:null});
it('KEY-09 确认整房处理只提交后台快照和已执行声明，不能猜逐卡结果',()=>{
 expect(()=>prepareRoomCheckout(preview,false,'合成核对')).toThrow('明确确认');
 expect(prepareRoomCheckout(preview,true,'合成线下已办理')).toEqual({snapshot:preview.snapshot,confirmedPerformed:true,reason:'合成线下已办理',impactConfirmation:{snapshot:preview.impact.snapshot,confirmed:true}});
 expect(()=>prepareRoomCheckout({...preview,occupied:true},true,'合成')).toThrow('在住');
 expect(()=>prepareRoomCheckout({...preview,blocked:true},true,'合成')).toThrow('设备');
});
it('KEY-09 只有当前无人且未执行的即时待办可显式选择桌位，不重发未知或补记',()=>{
 expect(prepareRoomCheckoutDispatch(preview,intent,other,true)).toEqual({expectedVersion:3,deskId:other,impactConfirmation:{snapshot:preview.impact.snapshot,confirmed:true}});
 expect(()=>prepareRoomCheckoutDispatch(preview,intent,other,false)).toThrow('明确确认');
 for(const state of ['PENDING','CLAIMED','UNKNOWN','FAILED','COMPLETED','CANCELLED','BACKFILL_REVIEW'] as const)expect(canDispatchRoomCheckout(preview,{...intent,state})).toBe(false);
 expect(canDispatchRoomCheckout(preview,{...intent,occurrenceKind:'BACKFILL'})).toBe(false);
 expect(canDispatchRoomCheckout({...preview,occupied:true},intent)).toBe(false);
 expect(canDispatchRoomCheckout({...preview,blocked:true},intent)).toBe(false);
 expect(canDispatchRoomCheckout(preview,{...intent,roomId:other})).toBe(false);
});
it('KEY-09 仅接受当前房间严格STALE契约，其他409或不完整事实保持拒绝',()=>{
 const failure=(code:string,body:unknown)=>new RequestFailure('rejected',code,'合成',undefined,409,{roomCheckout:body});
 expect(staleRoomCheckout(failure('STALE_VERSION',preview),id)).toEqual(preview);
 for(const value of [{...preview,roomId:other},{...preview,occupied:undefined},{...preview,extra:'不接受'},null])expect(staleRoomCheckout(failure('STALE_VERSION',value),id)).toBeNull();
 expect(staleRoomCheckout(failure('ROOM_DEVICE_EXECUTION_BLOCKED',preview),id)).toBeNull();
 expect(staleRoomCheckout(new RequestFailure('unknown','STALE_VERSION','未知',undefined,409,{roomCheckout:preview}),id)).toBeNull();
});

it('KEY-09 R1 排队必须携带前台实际看过的整房卡片快照，不能只传桌位版本',()=>{
 const body=prepareRoomCheckoutDispatch(preview,intent,other,true);
 expect(body).toMatchObject({impactConfirmation:{snapshot:preview.impact.snapshot,confirmed:true}});
});

it('KEY-09 R1 只接纳同房已拒绝的影响变化，不从未知回执或其他房间恢复确认',()=>{
 const failure=(code:string,roomId:string,impact:unknown,kind:'unknown'|'rejected'='rejected')=>new RequestFailure(kind,code,'合成变化',undefined,409,{roomId,impact});
 for(const code of ['ROOM_CHECKOUT_CONFIRMATION_REQUIRED','ROOM_CHECKOUT_CONFIRMATION_STALE'])expect(changedRoomCheckoutImpact(failure(code,id,preview.impact),id)).toEqual(preview.impact);
 for(const error of [failure('ROOM_CHECKOUT_CONFIRMATION_STALE',other,preview.impact),failure('ROOM_CHECKOUT_CONFIRMATION_STALE',id,{...preview.impact,otherStayCardCount:-1}),failure('ROOM_CHECKOUT_CONFIRMATION_STALE',id,preview.impact,'unknown'),failure('STALE_VERSION',id,preview.impact)])expect(changedRoomCheckoutImpact(error,id)).toBeNull();
});

it('KEY-09 R1 只为后台明确允许且尚未替代的影响变化取消记录建立新待办',()=>{
 const cancelled={...intent,state:'CANCELLED' as const,retryable:true};
 expect(canDispatchRoomCheckout(preview,cancelled)).toBe(true);
 expect(canDispatchRoomCheckout(preview,{...cancelled,replacementIntentId:id})).toBe(false);
 expect(canDispatchRoomCheckout(preview,{...cancelled,retryable:false})).toBe(false);
 for(const state of ['CLAIMED','UNKNOWN','FAILED','COMPLETED'] as const)expect(canDispatchRoomCheckout(preview,{...cancelled,state})).toBe(false);
 expect(()=>prepareRoomCheckoutDispatch(preview,cancelled,other,false)).toThrow('明确确认');
 expect(prepareRoomCheckoutDispatch(preview,cancelled,other,true)).toMatchObject({expectedVersion:cancelled.version,impactConfirmation:{snapshot:preview.impact.snapshot,confirmed:true}});
});
