import {expect,it} from 'vitest';
import {DeviceMovePreparationSchema,MoveStaySchema} from '@hms/contracts';
import {prepareDeviceMoveInput,prepareMoveReissue,preparedMoveCommit,prepareMoveReconciliation,prepareMoveRecovery} from './move-form';
const id='00000000-0000-4000-8000-000000000001',other='00000000-0000-4000-8000-000000000002';
const move=MoveStaySchema.parse({scope:'ROOM',expectedVersion:4,expectedStayVersion:7,targetStayId:id,targetRoomId:other,targetRoomVersion:2,allocationMode:'EXCLUSIVE',reason:'合成设备目标房',occurrence:{kind:'NOW'},targetManualCards:[]});
const preparation=DeviceMovePreparationSchema.parse({id,reservationId:id,sourceStayId:id,sourceRoomId:id,targetStayId:id,targetRoomId:other,deskId:id,move,commandId:other,readyCardCount:1,unverifiedCardCount:1,canReissue:false,canCommit:true,consumedAt:null,currentTargetStayVersion:null,targetError:null,commands:[{id:other,state:'UNKNOWN',amount:2,confirmedCardCount:1,unverifiedCardCount:1,allowedReissue:false}],cards:[]});
it('KEY-08 设备换房准备显式填写数量，不夹带人工卡或预先假定新住宿已创建',()=>{
 const form={deskId:id,amount:'2',confirmed:false};expect(()=>prepareDeviceMoveInput(move,form)).toThrow('明确确认');
 expect(prepareDeviceMoveInput(move,{...form,confirmed:true})).toEqual({deskId:id,amount:2,move});
 expect(()=>prepareDeviceMoveInput({...move,devicePreparationId:id},{...form,confirmed:true})).toThrow();
 expect(()=>prepareDeviceMoveInput(move,{...form,amount:'1e2',confirmed:true})).toThrow('数量');
});
it('KEY-05 换房完成后只凭新READ恢复到当前目标版本，不允许重发或再用原move版本',()=>{
 const input={commandId:other,readCommandId:id,reason:'合成换房后找回卡',confirmed:true};
 expect(()=>prepareMoveRecovery(preparation,input)).toThrow('已完成');
 const completed={...preparation,consumedAt:'2026-10-03T00:01:00Z',currentTargetStayVersion:9};
 expect(prepareMoveRecovery(completed,input)).toEqual({commandId:other,readCommandId:id,expectedTargetStayVersion:9,reason:input.reason,confirmedPhysicalReview:true});
 expect(()=>prepareMoveRecovery(completed,{...input,confirmed:false})).toThrow('明确确认');
});
it('KEY-08 最终使用后台原换房快照和canCommit，不偷改版本也不把允许重发当作搬人前提',()=>{
 expect(()=>preparedMoveCommit(preparation,false)).toThrow('明确确认');
 expect(preparedMoveCommit(preparation,true)).toEqual({...move,devicePreparationId:id});
 expect(move.expectedVersion).toBe(4);expect(preparation.canReissue).toBe(false);
 for(const changes of [{canCommit:false},{consumedAt:'2026-10-03T00:00:00Z'},{targetError:'STALE_VERSION'}])expect(()=>preparedMoveCommit({...preparation,...changes},true)).toThrow('尚未满足');
});
it('KEY-09 设备换房仅追加本次明确选择的整房退房桌位，不继承准备中的旧桌位',()=>{
 const old={...preparation,move:{...move,deviceCheckouts:[{roomId:id,deskId:id}]}};
 expect(preparedMoveCommit(old,true)).not.toHaveProperty('deviceCheckouts');
 expect(preparedMoveCommit(old,true,[{roomId:id,deskId:other}])).toEqual({...move,devicePreparationId:id,deviceCheckouts:[{roomId:id,deskId:other}]});
 expect(old.move.deviceCheckouts[0]?.deskId).toBe(id);
});
it('KEY-08 部分成功只明确补发所需张数，不补满原amount；UNKNOWN未许可不能重发',()=>{
 expect(()=>prepareMoveReissue(preparation,'1',true)).toThrow('不能再次');
 expect(prepareMoveReissue({...preparation,canReissue:true},'1',true)).toEqual({amount:1});
 expect(()=>prepareMoveReissue({...preparation,canReissue:true},'1',false)).toThrow('明确确认');
});
it('KEY-05 换房核对只引用本准备未知命令和实际READ，允许重发明确核对此命令未核实数',()=>{
 const input={commandId:other,readCommandId:id,decision:'REGISTER_CARD' as const,reason:'合成已读实物',confirmed:true,unverified:'99'};
 expect(prepareMoveReconciliation(preparation,input)).toEqual({commandId:other,readCommandId:id,decision:'REGISTER_CARD',reason:input.reason,confirmedPhysicalReview:true});
 expect(()=>prepareMoveReconciliation(preparation,{...input,decision:'ALLOW_REISSUE'})).toThrow('未核实');
 expect(prepareMoveReconciliation(preparation,{...input,decision:'ALLOW_REISSUE',unverified:'1'})).toMatchObject({acknowledgedUnverifiedCount:1});
 expect(()=>prepareMoveReconciliation(preparation,{...input,commandId:id})).toThrow('当前的未知命令');
 expect(()=>prepareMoveReconciliation(preparation,{...input,confirmed:false})).toThrow('明确确认');
});

it('KEY-09 R1 最终设备换房保留本次源房影响确认，不复用准备时旧选择',()=>{
 const selection={roomId:id,deskId:other,impactConfirmation:{snapshot:'a'.repeat(64),confirmed:true as const}};
 expect(preparedMoveCommit(preparation,true,[selection]).deviceCheckouts).toEqual([selection]);
});
