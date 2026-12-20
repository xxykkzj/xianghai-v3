import {it,expect} from 'vitest';
import {decodeApproval,decodeApprovalEvent} from './approval-wire.js';
const context={scopeId:'scope',corpId:'corp',instanceId:'instance',templateId:'template',approvalTimeZone:'Asia/Shanghai' as const};
const link='https://aflow.dingtalk.com/dingtalk/mobile/homepage.htm?corpid=corp&procInstId=instance#approval';
const detail=()=>({result:{originatorUserId:'staff',createTime:'2026-10-01 09:00:00',status:'COMPLETED',result:'agree',formComponentValues:[]}});
function event(url:unknown=link){return{type:'EVENT',headers:{eventId:'event',messageId:'message',eventType:'bpms_instance_change',eventCorpId:'corp',time:'1790816400000'},data:JSON.stringify({processInstanceId:'instance',processCode:'template',type:'finish',result:'agree',url})};}
it('[APR-06] documented canonical instance URL is available to HTTP-only backfill without inventing a task or represented person',()=>{const result=decodeApproval(detail(),context,'合成员工');expect(result.approvalLink).toBe(link);expect(result.onBehalfSubject).toBeNull();});
it('[APR-06] event URL is projected to the bound official instance and drops unneeded source parameters',()=>{const raw=link.replace('#approval','&dd_share=false&taskId=opaque-task&dd_from=corp#approval');expect(decodeApprovalEvent(event(raw),context).approvalLink).toBe(link);});
it.each([link.replace('corp&','other&'),link.replace('instance#','other#'),link.replace('aflow.dingtalk.com','foreign.invalid'),link.replace('#approval','&procInstId=other'),link.replace('https:','http:')])('[APR-06] conflicting or external explicit event URL is not forwarded: %s',url=>{expect(decodeApprovalEvent(event(url),context).approvalLink).toBeNull();});
it('[APR-06] task from a different instance cannot supply or silently overwrite the expected instance link',()=>{expect(()=>decodeApproval({...detail(),result:{...detail().result,tasks:[{processInstanceId:'other',mobileUrl:link}]}},context,'合成员工')).toThrow('PROVIDER_RESPONSE_INVALID');});
