import { describe, expect, it } from 'vitest';
import { safeApprovalLink } from '../src/server/approval-link.js';
import { parseApprovalPayload, resolveApprovalCorrection } from '../src/server/approval-parser.js';
import { syntheticApprovalForm, syntheticApprovalMapping } from './helpers/approval-form.js';
const instanceId='synthetic-instance',corpId='synthetic-corp';
const valid=`https://aflow.dingtalk.com/dingtalk/mobile/homepage.htm?corpid=${corpId}&dd_share=false&showmenu=true&dd_progress=false&back=native&procInstId=${instanceId}&taskId=&dinghash=approval&dd_from=isv#approval`;
describe('APR-06 approved-source links',()=>{
 it('APR-06 accepts only a documented official instance link bound to the fetched instance and corporation',()=>{expect(safeApprovalLink(valid,{instanceId,corpId})).toBe(valid);});
 it.each([valid.replace('https:','http:'),valid.replace('aflow.dingtalk.com','aflow.dingtalk.com.example.test'),valid.replace('aflow.dingtalk.com','secret@aflow.dingtalk.com'),valid.replace('aflow.dingtalk.com','aflow.dingtalk.com:8443'),valid.replace('/mobile/','/mobile/../mobile/'),valid.replace('procInstId=synthetic-instance','procInstId=other'),valid.replace('corpid=synthetic-corp','corpid=other'),valid.replace('#approval','#access_token=synthetic-secret'),valid.replace('#approval','&access_token=synthetic-secret'),valid.replace('#approval','&procInstId=other'),valid.replace('taskId=','taskId=synthetic-secret')])('APR-06 rejects unsafe source link %s',value=>{expect(safeApprovalLink(value,{instanceId,corpId})).toBeNull();});
 it('APR-06 preserves the verified source link through normalization and human correction',()=>{const {form,identities}=syntheticApprovalForm();const payload=parseApprovalPayload({...form,approvalLink:valid,corpId},syntheticApprovalMapping,identities);expect(payload.approvalLink).toBe(valid);const corrected=resolveApprovalCorrection({startDate:payload.startDate,lastNight:payload.lastNight,declaredDuration:payload.declaredDuration,referrer:payload.referrer,rows:payload.rows.map(row=>({rowId:row.rowId,name:row.name,gender:row.gender,phone:row.phone,document:{action:'KEEP'}}))},payload);expect(corrected.approvalLink).toBe(valid);});
});
