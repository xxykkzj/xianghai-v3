import {MoveStaySchema,PrepareDeviceMoveSchema,ReissueDeviceMoveSchema,ReconcileDeviceMoveSchema,RecoverDeviceMoveCardSchema,type DeviceMovePreparation,type RoomCheckoutDeskSelectionSchema} from '@hms/contracts';
import type {CommandDraft} from './command-form';
function amount(value:string){if(!/^\d{1,3}$/.test(value)||Number(value)<1||Number(value)>100)throw new Error('制卡数量须为 1–100 的整数。');return Number(value);}
export function prepareDeviceMoveInput(move:unknown,draft:CommandDraft){
 if(!draft.confirmed)throw new Error('请明确确认目标房间、桌位和本次制卡数量。');
 return PrepareDeviceMoveSchema.parse({move,deskId:draft.deskId,amount:amount(draft.amount)});
}
export function prepareMoveReissue(preparation:DeviceMovePreparation,value:string,confirmed:boolean){
 if(!preparation.canReissue||preparation.consumedAt||preparation.targetError)throw new Error('当前准备不能再次制卡，请先核对设备结果和换房方案。');
 if(!confirmed)throw new Error('请明确确认另行需要的制卡数量。');
 return ReissueDeviceMoveSchema.parse({amount:amount(value)});
}
export function preparedMoveCommit(preparation:DeviceMovePreparation,confirmed:boolean,deviceCheckouts:readonly ReturnType<typeof RoomCheckoutDeskSelectionSchema.parse>[]=[]){
 if(!preparation.canCommit||preparation.consumedAt||preparation.targetError)throw new Error('目标卡和换房方案尚未满足提交条件，请刷新核对。');
 if(!confirmed)throw new Error('请明确确认目标卡已备好，现在完成这次换房。');
 // Never replace versions or move physical cards into a different plan.
 const {deviceCheckouts:previousDeskSelection,...move}=preparation.move;void previousDeskSelection;
 return MoveStaySchema.parse({...move,devicePreparationId:preparation.id,...(deviceCheckouts.length?{deviceCheckouts:deviceCheckouts.map(row=>({...row}))}:{})});
}
export function prepareMoveReconciliation(preparation:DeviceMovePreparation,input:{commandId:string;readCommandId:string;decision:'REGISTER_CARD'|'ALLOW_REISSUE';reason:string;confirmed:boolean;unverified:string}){
 const command=preparation.commands.find(row=>row.id===input.commandId);
 if(!command||command.state!=='UNKNOWN'||preparation.consumedAt||preparation.targetError)throw new Error('请先核对这份准备当前的未知命令。');
 if(!input.confirmed)throw new Error('请明确确认读卡事实和当前剩余风险。');
 if(input.decision==='ALLOW_REISSUE'&&(!/^\d{1,3}$/.test(input.unverified)||Number(input.unverified)!==command.unverifiedCardCount))throw new Error('请再次输入这条命令当前未核实的张数。');
 return ReconcileDeviceMoveSchema.parse({commandId:command.id,readCommandId:input.readCommandId,decision:input.decision,reason:input.reason,confirmedPhysicalReview:true,...(input.decision==='ALLOW_REISSUE'?{acknowledgedUnverifiedCount:Number(input.unverified)}:{})});
}
export function prepareMoveRecovery(preparation:DeviceMovePreparation,input:{commandId:string;readCommandId:string;reason:string;confirmed:boolean}){
 if(!preparation.consumedAt||preparation.currentTargetStayVersion===null||!preparation.commands.some(command=>command.id===input.commandId&&command.state==='UNKNOWN'))throw new Error('请重新核对已完成换房的未知命令和当前目标住宿。');
 if(!input.confirmed)throw new Error('请明确确认本次新读卡和目标住宿。');
 return RecoverDeviceMoveCardSchema.parse({commandId:input.commandId,readCommandId:input.readCommandId,expectedTargetStayVersion:preparation.currentTargetStayVersion,reason:input.reason,confirmedPhysicalReview:true});
}
