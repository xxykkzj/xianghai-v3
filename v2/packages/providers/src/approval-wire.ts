import {officialApprovalLink} from './approval-link.js';
import {parseProviderJson} from './json.js';
import {z} from 'zod';
import {ProviderApprovalFormSchema,ProviderApprovalEventSchema,type ProviderApprovalForm,type ProviderApprovalEvent,type ProviderApprovalAction} from '@hms/contracts/server';
import {ProviderFailure} from './http.js';
export interface ApprovalContext {scopeId:string;corpId:string;templateId:string;instanceId:string;approvalTimeZone:'Asia/Shanghai'}
const id=z.string().min(1).max(200),scalar=z.union([z.string().max(100000),z.number().finite(),z.boolean(),z.null()]);
const rawField=z.object({id:id.optional(),key:id.optional(),name:z.string().max(200).optional(),label:z.string().max(200).optional(),componentType:z.string().max(100).optional(),type:z.string().max(100).optional(),value:scalar});
function fail():never{throw new ProviderFailure('PROVIDER_RESPONSE_INVALID');}
function unique(values:string[]){if(new Set(values).size!==values.length)fail();}
function parseJsonOnce(value:unknown):unknown{if(typeof value!=='string')return fail();try{return parseProviderJson(value);}catch{return fail();}}
function cell(raw:unknown){const item=rawField.parse(raw),label=item.label??item.name??'',key=item.key??item.id??label;if(!key)return fail();return {key,label,componentType:item.componentType??item.type??'',value:item.value};}
function rangeLabel(label:string){if(!label.startsWith('['))return label;try{const titles=JSON.parse(label);return Array.isArray(titles)&&typeof titles[0]==='string'&&titles[0]?titles[0]:label;}catch{return label;}}
function cells(raw:unknown){const result=z.array(z.unknown()).max(100).parse(raw).map(cell);unique(result.map(item=>item.key));return result;}
function date(value:unknown){
 if(typeof value==='number'&&Number.isSafeInteger(value)&&value>0)return new Date(value).toISOString();
 if(typeof value!=='string')return fail();
 if(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)){
  const result=new Date(value.replace(' ','T')+'+08:00');if(!Number.isFinite(result.getTime())||new Date(result.getTime()+8*3600000).toISOString().slice(0,19)!==value.replace(' ','T'))return fail();return result.toISOString();
 }
 // DingTalk v1.0 workflow returns minute-precision times such as 2026-12-21T16:00Z that are Beijing wall time despite the Z.
 const minute=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})Z$/.exec(value);
 if(minute){const result=new Date(minute[1]+':00+08:00');return Number.isFinite(result.getTime())?result.toISOString():fail();}
 const checked=z.iso.datetime({offset:true}).safeParse(value);return checked.success?new Date(checked.data).toISOString():fail();
}
function finalAction(status:string,result:string|undefined):ProviderApprovalAction{
 if(status==='COMPLETED')return result==='agree'?'AGREE':result==='refuse'?'REFUSE':'OTHER';
 if(status==='TERMINATED'||status==='CANCELED')return 'REVOKE';
 return status==='NEW'||status==='RUNNING'?'START':'OTHER';
}
/** templateId is the trusted persisted inbox/list context, not an independently returned vendor field. */
export function decodeApproval(raw:unknown,context:ApprovalContext,submitterName:string):ProviderApprovalForm{
 try{
  if(context.approvalTimeZone!=='Asia/Shanghai')fail();
  const response=z.object({success:z.union([z.literal(true),z.literal('true')]).optional(),result:z.object({processCode:id.optional(),processInstanceId:id.optional(),corpId:id.optional(),createTime:z.union([z.string(),z.number()]),originatorUserId:id,status:z.string(),result:z.string().optional(),formComponentValues:z.array(rawField).max(200),tasks:z.array(z.object({processInstanceId:id.optional()})).max(1000).optional()})}).parse(raw),value=response.result;
  if(value.processCode!==undefined&&value.processCode!==context.templateId||value.processInstanceId!==undefined&&value.processInstanceId!==context.instanceId||value.corpId!==undefined&&value.corpId!==context.corpId)fail();
  if(value.tasks?.some(task=>task.processInstanceId!==undefined&&task.processInstanceId!==context.instanceId))fail();
  const fields=value.formComponentValues.map(item=>{
   const base=cell(item);
   // DingTalk names a range control by both of its titles, e.g. ["住宿日期","结束时间"]; operators map it by the first.
   if(base.componentType==='DDDateRangeField')return {...base,label:rangeLabel(base.label),value:z.array(scalar).min(2).max(3).parse(parseJsonOnce(item.value))};
   if(base.componentType!=='TableField')return base;
   const rows=z.array(z.object({rowNumber:z.union([id,z.number().int().nonnegative().safe()]),rowValue:z.unknown()})).max(1000).parse(parseJsonOnce(item.value));
   unique(rows.map(row=>String(row.rowNumber)));
   return {...base,value:rows.map((row,index)=>({sourceRowKey:String(row.rowNumber),originalRowNumber:index+1,cells:cells(row.rowValue)}))};
  });
  unique(fields.map(item=>item.key));
  return ProviderApprovalFormSchema.parse({instanceId:context.instanceId,templateId:context.templateId,corpId:context.corpId,approvalLink:officialApprovalLink(context),finalAction:finalAction(value.status,value.result),submittedAt:date(value.createTime),submitter:{userId:value.originatorUserId,name:submitterName},onBehalfSubject:null,fields,raw});
 }catch{return fail();}
}
export function decodeApprovalEvent(raw:unknown,context:{scopeId:string;corpId:string}):ProviderApprovalEvent{
 try{
  const frame=z.object({type:z.literal('EVENT'),headers:z.object({eventId:id,messageId:id,eventType:z.literal('bpms_instance_change'),eventCorpId:id,time:z.string().regex(/^\d+$/)}),data:z.string().max(1048576)}).parse(raw);
  const event=z.object({EventType:z.literal('bpms_instance_change').optional(),corpId:id.optional(),processInstanceId:id,processCode:id,type:z.string(),result:z.string().optional(),url:z.unknown().optional(),createTime:z.number().int().positive().optional(),finishTime:z.number().int().positive().optional()}).parse(parseJsonOnce(frame.data));
  if(frame.headers.eventCorpId!==context.corpId||event.corpId!==undefined&&event.corpId!==context.corpId)fail();
  const action:ProviderApprovalAction=event.type==='finish'?(event.result==='agree'?'AGREE':event.result==='refuse'?'REFUSE':'OTHER'):event.type==='start'?'START':event.type==='terminate'?'REVOKE':'OTHER';
  return ProviderApprovalEventSchema.parse({scopeId:context.scopeId,corpId:context.corpId,eventId:frame.headers.eventId,messageId:frame.headers.messageId,instanceId:event.processInstanceId,templateId:event.processCode,approvalLink:officialApprovalLink({corpId:context.corpId,instanceId:event.processInstanceId},event.url),action,occurredAt:date(event.finishTime??event.createTime??Number(frame.headers.time)),raw:event});
 }catch{return fail();}
}
