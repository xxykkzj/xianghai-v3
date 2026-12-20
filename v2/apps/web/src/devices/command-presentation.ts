import type { DeviceCommandPayload, DeviceReadObservation, StaffDeviceCommand } from '@hms/contracts';
import {displayInstant} from '../stays/time';
export const commandKindLabels:Record<DeviceCommandPayload['kind'],string>={READ:'读取房卡',ISSUE:'设备制卡',DISABLE:'逐张注销收卡',CHECKOUT:'整房门锁退房'};
export const commandStateLabels={PENDING:'待执行',CLAIMED:'已领取，等待设备回报',SUCCEEDED:'设备已回报成功',FAILED:'设备命令未全部完成',UNKNOWN:'结果未知，请先读卡核对'};
export const businessStateLabels={PENDING:'住宿登记待处理',APPLIED:'已应用到住宿房卡记录',REQUIRES_RECONCILIATION:'住宿登记仍需人工核对',NO_CHANGE:'没有更改住宿房卡记录'};
export const deviceErrorLabels:Record<string,string>={NO_CARD:'未检测到卡，请放好卡后明确发起新的操作。',ENCODER_OFFLINE:'发卡器未连接，请核对前台电脑。',DUPLICATE_CARD:'本批次重复放入同一张卡，请换一张卡；已写好的卡保留。',CARD_MISMATCH:'卡片与本次目标不一致，请核对实体卡。',VENDOR_ERROR:'门锁软件返回错误，请核对已写好的卡。',VENDOR_PROTOCOL_INVALID:'门锁返回内容无法确认，请先读卡核对。',NETWORK_TIMEOUT:'等待设备回报超时，请先读卡，不要直接重发。',SERVICE_STOPPED:'设备服务中断，请先核对实体卡。',UNKNOWN:'设备结果无法确认，请先读卡。'};
export function commandErrorText(result:NonNullable<StaffDeviceCommand['result']>) {
 if(result.kind==='DISABLE'&&result.outcome==='FAILED') {
  switch(result.errorCode) {
   case 'ENCODER_OFFLINE': return '发卡器离线，注销未完成。请检查发卡器连接。';
   case 'NETWORK_TIMEOUT': return '读卡通信超时，注销未完成。请检查必达服务和发卡器连接。';
   case 'SERVICE_STOPPED': return '设备服务中断，注销未完成。请检查桥接程序。';
   case 'VENDOR_PROTOCOL_INVALID': return '与必达服务通信异常，注销未完成。请检查必达服务。';
   case 'VENDOR_ERROR': return '必达服务报错，注销未完成。请检查必达服务。';
  }
 }
 if(result.kind==='DISABLE'&&result.errorCode==='CARD_MISMATCH') {
  return result.outcome==='FAILED'
   ?'卡不符或读卡不清，注销未完成。请核对所选记录，放好对应的房卡。'
   :'卡不符，注销结果未知。请先读卡核对，切勿重复注销。';
 }
 return deviceErrorLabels[result.errorCode??'']??'设备返回错误，请核对实际卡片。';
}
export function issueSummary(command:StaffDeviceCommand,preparationBatch?:{confirmedCardCount:number;unverifiedCardCount:number}) {
 if(command.payload.kind!=='ISSUE')return null;
 const counts=preparationBatch??command;
 return {requested:command.payload.amount,confirmed:counts.confirmedCardCount,unverified:counts.unverifiedCardCount,
  failedRemainder:command.state==='FAILED'&&command.result?.kind==='ISSUE'&&command.result.outcome==='FAILED'?Math.max(0,command.payload.amount-counts.confirmedCardCount):null};
}
export function physicalCardState(card:StaffDeviceCommand['cards'][number]) {
 return card.voidedAt?'已通过整房退房处理':card.keyCardId?'已登记到住宿':'已写入实体卡，尚未关联住宿';
}
export function needsDeviceReconciliation(command:StaffDeviceCommand) {
 return command.payload.kind==='ISSUE'&&(command.state==='UNKNOWN'||command.businessState==='REQUIRES_RECONCILIATION')&&!command.allowedReissue;
}
export function isConfirmedNoCard(command:Pick<StaffDeviceCommand,'payload'|'result'>|null|undefined){
 return Boolean(command?.payload.kind==='READ'&&command.result?.kind==='READ'&&command.result.outcome==='FAILED'&&command.result.errorCode==='NO_CARD'&&command.result.card===null&&!command.result.observations?.length);
}
export function readObservationFacts(observation:DeviceReadObservation){return[
 {label:'芯片序列号',value:observation.chipSerial??'未读到'},
 {label:'门锁代号',value:observation.lockCode??'未读到'},
 {label:'有效期开始',value:observation.validFrom?displayInstant(observation.validFrom):'未读到'},
 {label:'有效期结束',value:observation.validUntil?displayInstant(observation.validUntil):'未读到'},
 {label:'卡片类型',value:observation.guestCard===null?'未读到':observation.guestCard?'客房卡':'非客房卡'},
];}
