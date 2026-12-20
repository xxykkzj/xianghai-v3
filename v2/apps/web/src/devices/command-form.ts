import { CreateDeviceCommandSchema, ReconcileDeviceCommandSchema } from '@hms/contracts';
export type CommandTarget = {kind:'READ'} | {kind:'ISSUE';roomStayId:string;expectedStayVersion:number} | {kind:'DISABLE';keyCardId:string;expectedCardVersion:number};
export interface CommandDraft {deskId:string;amount:string;confirmed:boolean}
export function emptyCommandDraft():CommandDraft {return {deskId:'',amount:'1',confirmed:false};}
export function prepareCommand(target:CommandTarget,draft:CommandDraft) {
 if(!draft.confirmed)throw new Error('请先明确确认本次设备操作。');
 if(target.kind==='ISSUE'&&(!/^\d{1,3}$/.test(draft.amount)||Number(draft.amount)<1||Number(draft.amount)>100))throw new Error('制卡数量须为 1–100 的整数。');
 return CreateDeviceCommandSchema.parse({...target,deskId:draft.deskId,...(target.kind==='ISSUE'?{amount:Number(draft.amount)}:{})});
}
export interface ReconciliationDraft {decision:'REGISTER_CARD'|'ALLOW_REISSUE';readCommandId:string;expectedStayVersion:number;reason:string;confirmed:boolean;acknowledgedUnverifiedCount:number}
export function prepareCommandReconciliation(draft:ReconciliationDraft) {
 if(!draft.confirmed)throw new Error('请先逐项核对读卡事实，并明确确认本次处理。');
 return ReconcileDeviceCommandSchema.parse({decision:draft.decision,readCommandId:draft.readCommandId,expectedStayVersion:draft.expectedStayVersion,reason:draft.reason,confirmedPhysicalReview:true,...(draft.decision==='ALLOW_REISSUE'?{acknowledgedUnverifiedCount:draft.acknowledgedUnverifiedCount}:{})});
}
