import { expect, it } from 'vitest';
import { emptyCommandDraft, prepareCommand, prepareCommandReconciliation } from './command-form';
const deskId='00000000-0000-4000-8000-000000000001', stayId='00000000-0000-4000-8000-000000000002';
const target={kind:'ISSUE' as const,roomStayId:stayId,expectedStayVersion:3};
it('KEY-04 默认制卡一张且未确认，不自动把确认勾选改为真',()=>{
 const form=emptyCommandDraft();expect(form.amount).toBe('1');expect(form.confirmed).toBe(false);
 expect(()=>prepareCommand(target,{...form,deskId})).toThrow('确认');
 expect(prepareCommand(target,{...form,deskId,confirmed:true})).toEqual({...target,deskId,amount:1});
});
it.each(['0','101','-1','1.5','1e2','', ' 4 '])('KEY-04 数量 %s 无效时不创建命令',amount=>{
 expect(()=>prepareCommand(target,{deskId,amount,confirmed:true})).toThrow('数量');
});
it('KEY-04 KEY-07 UI只发送明确数量，不猜制卡类型、卡号或有效期',()=>{
 expect(prepareCommand(target,{deskId,amount:'4',confirmed:true})).toEqual({...target,deskId,amount:4});
 expect(prepareCommand({kind:'READ'},{deskId,amount:'n/a',confirmed:true})).toEqual({kind:'READ',deskId});
 expect(prepareCommand({kind:'DISABLE',keyCardId:stayId,expectedCardVersion:9},{deskId,amount:'n/a',confirmed:true})).toEqual({kind:'DISABLE',keyCardId:stayId,expectedCardVersion:9,deskId});
});
it('KEY-05 未勾选不能补登记；允许重发须明确服务器未核实数，不能附带芯片或有效期',()=>{
 const form={decision:'ALLOW_REISSUE' as const,readCommandId:deskId,expectedStayVersion:3,reason:'合成已逐张核对',confirmed:false,acknowledgedUnverifiedCount:2};
 expect(()=>prepareCommandReconciliation(form)).toThrow('确认');
 expect(prepareCommandReconciliation({...form,confirmed:true})).toEqual({decision:'ALLOW_REISSUE',readCommandId:deskId,expectedStayVersion:3,reason:form.reason,confirmedPhysicalReview:true,acknowledgedUnverifiedCount:2});
 expect(prepareCommandReconciliation({...form,decision:'REGISTER_CARD',confirmed:true})).toEqual({decision:'REGISTER_CARD',readCommandId:deskId,expectedStayVersion:3,reason:form.reason,confirmedPhysicalReview:true});
});
