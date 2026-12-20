import {expect,it} from 'vitest';
import {StaffDeviceCommandSchema} from '@hms/contracts';
import {commandErrorText,issueSummary,physicalCardState,needsDeviceReconciliation,deviceErrorLabels,isConfirmedNoCard,readObservationFacts} from './command-presentation';
it.each([
 ['ENCODER_OFFLINE','发卡器离线'],['NETWORK_TIMEOUT','通信超时'],['SERVICE_STOPPED','服务中断'],
 ['VENDOR_PROTOCOL_INVALID','通信异常'],['VENDOR_ERROR','必达服务报错'],['NO_CARD','未检测到卡'],
] as const)('KEY-08 注销预读 %s 提示具体原因', (errorCode,reason)=>{
 const text=commandErrorText({kind:'DISABLE',outcome:'FAILED',errorCode,chipSerial:null});
 expect(text).toContain(reason);
 expect(text).not.toContain('卡不符');
});
it('KEY-08 注销前卡不符提示核对记录，注销后芯片不符保留结果未知',()=>{
 const mismatch={kind:'DISABLE',errorCode:'CARD_MISMATCH',chipSerial:null} as const;
 expect(commandErrorText({...mismatch,outcome:'FAILED'})).toContain('卡不符或读卡不清，注销未完成');
 expect(commandErrorText({...mismatch,outcome:'UNKNOWN',chipSerial:'SYNTH-B'})).toContain('注销结果未知');
});
const id='00000000-0000-4000-8000-000000000001',at='2026-10-03T00:00:00Z';
const base=StaffDeviceCommandSchema.parse({id,deskId:id,deviceId:id,roomId:id,roomStayId:id,keyCardId:null,state:'UNKNOWN',payload:{kind:'ISSUE',lockCode:'合成锁',amount:4,issueKind:'NEW',validFrom:at,validUntil:'2026-10-06T04:00:00Z'},createdAt:at,claimedAt:at,unknownAfter:'2026-10-03T00:06:00Z',finishedAt:at,businessState:'REQUIRES_RECONCILIATION',businessError:null,result:null,cards:[],confirmedCardCount:2,unverifiedCardCount:2,allowedReissue:false});
it('KEY-04 KEY-05 未知时用服务端确认/未核实数，不把整批或剩余猜成失败',()=>{expect(issueSummary(base)).toEqual({requested:4,confirmed:2,unverified:2,failedRemainder:null});expect(needsDeviceReconciliation(base)).toBe(true);});
it('KEY-04 错误伴有已写好卡时保留实际数量，补发不得等于原整批数',()=>{const partial=StaffDeviceCommandSchema.parse({...base,state:'FAILED',businessState:'APPLIED',unverifiedCardCount:0,result:{kind:'ISSUE',outcome:'FAILED',errorCode:'NO_CARD',cards:[{chipSerial:'SYNTH-A',validFrom:at,validUntil:'2026-10-06T04:00:00Z'},{chipSerial:'SYNTH-B',validFrom:at,validUntil:'2026-10-06T04:00:00Z'}]}});expect(issueSummary(partial)?.failedRemainder).toBe(2);expect(needsDeviceReconciliation(partial)).toBe(false);});
it('KEY-05 允许重发不改未知历史，也不自动创建新命令',()=>{expect(needsDeviceReconciliation({...base,allowedReissue:true})).toBe(false);expect({...base,allowedReissue:true}.state).toBe('UNKNOWN');});
it('KEY-08 目标卡尚未绑定住宿时，换房准备使用后台批次确认数，不显示普通绑定数为零',()=>{const command=StaffDeviceCommandSchema.parse({...base,state:'FAILED',confirmedCardCount:0,unverifiedCardCount:4,result:{kind:'ISSUE',outcome:'FAILED',errorCode:'NO_CARD',cards:[]}});expect(issueSummary(command,{confirmedCardCount:2,unverifiedCardCount:2})).toEqual({requested:4,confirmed:2,unverified:2,failedRemainder:2});expect(command.confirmedCardCount).toBe(0);});
it('KEY-02 KEY-09 未绑定实体卡和已整房退房卡不会冒充正常已发卡',()=>{const card={ordinal:0,chipSerial:'0aBc',validFrom:at,validUntil:'2026-10-06T04:00:00Z',keyCardId:null,voidedAt:null,bindingError:'COMMAND_TARGET_CHANGED'};expect(physicalCardState(card)).toContain('尚未关联');expect(physicalCardState({...card,keyCardId:id})).toContain('已登记');expect(physicalCardState({...card,voidedAt:at})).toContain('退房处理');expect(deviceErrorLabels['DUPLICATE_CARD']).toContain('换一张卡');});
it('KEY-05 部分读卡事实即使伴随NO_CARD也不能判为无卡或允许另发',()=>{
 const result={kind:'READ' as const,outcome:'FAILED' as const,errorCode:'NO_CARD' as const,card:null};
 expect(isConfirmedNoCard({payload:{kind:'READ'},result})).toBe(true);
 const observation={chipSerial:'00aBc-SYNTH-PARTIAL',lockCode:null,validFrom:null,validUntil:null,guestCard:null};
 expect(isConfirmedNoCard({payload:{kind:'READ'},result:{...result,observations:[observation]}})).toBe(false);
 expect(isConfirmedNoCard({payload:{kind:'READ'},result:{...result,observations:[{...observation,chipSerial:null,guestCard:false}]}})).toBe(false);
 expect(isConfirmedNoCard(null)).toBe(false);
});
it('KEY-02 部分观察逐字段展示，缺失不补时间或猜测芯片和门锁含义',()=>{
 expect(readObservationFacts({chipSerial:'00aBc-SYNTH',lockCode:'000003',validFrom:null,validUntil:null,guestCard:false})).toEqual([{label:'芯片序列号',value:'00aBc-SYNTH'},{label:'门锁代号',value:'000003'},{label:'有效期开始',value:'未读到'},{label:'有效期结束',value:'未读到'},{label:'卡片类型',value:'非客房卡'}]);
});
