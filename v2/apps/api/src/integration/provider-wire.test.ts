import {ApprovalMappingResponseSchema,ApprovalResponseSchema,ApprovalCorrectionResponseSchema} from '@hms/contracts';
import {randomUUID} from 'node:crypto';
import {beforeAll,afterAll,it,expect,inject,vi} from 'vitest';
import {createDingTalkProviders,decodeApprovalEvent,type ProviderFetch,type StreamSocket} from '@hms/providers';
import {createDevelopmentApplication} from '../dev-application.js';
import {integrationPersonalDataConfig} from './personal-data-test-config.js';
import {asJson} from '../inventory-common.js';
import {acceptApprovalEvent,processApprovalInbox} from '../approval-processing.js';
import {processApprovalBackfill} from '../approval-backfills.js';
import {startApprovalStream} from '../approval-stream.js';
const scopeId=randomUUID(),corpId='synthetic-corp',origin='http://127.0.0.1:5173',adminId='00000000-0000-4000-8000-000000000001';
const forms=new Map<string,unknown>(),calls:{path:string;body:Record<string,unknown>}[]=[],sockets:Socket[]=[];let connectEvent:unknown;
let listFailure=false;const lists=new Map<string,string[]>();
class Socket extends EventTarget implements StreamSocket{
 readyState=0;sent:{messageId:string;status:string}[]=[];
 send(text:string){const raw=JSON.parse(text) as {headers:{messageId:string};data:string};const data=JSON.parse(raw.data) as {status:string};this.sent.push({messageId:raw.headers.messageId,status:data.status});}
 close(){if(this.readyState===3)return;this.readyState=3;this.dispatchEvent(new Event('close'));}
 receive(raw:unknown){const event=new Event('message');Object.defineProperty(event,'data',{value:JSON.stringify(raw)});this.dispatchEvent(event);}
 open(){this.readyState=1;this.dispatchEvent(new Event('open'));if(connectEvent)this.receive(connectEvent);}
}
const fetcher:ProviderFetch=async(url,init)=>{
 const body=init.body?JSON.parse(String(init.body)) as Record<string,unknown>:{};calls.push({path:url.pathname,body});
 let value:unknown;
 if(url.pathname==='/v1.0/oauth2/accessToken')value={accessToken:'synthetic-integration-token',expireIn:7200};
 else if(url.pathname==='/v1.0/gateway/connections/open')value={endpoint:'wss://wss-open-connection.dingtalk.com/connect',ticket:'synthetic-ticket'};
 else if(url.pathname==='/v1.0/workflow/processInstances'){value=forms.get(url.searchParams.get('processInstanceId')??'');if(!value)throw new Error('SYNTHETIC_DETAIL_MISSING');}
 else if(url.pathname==='/topapi/v2/user/get')value={errcode:0,result:{userid:body.userid,name:'合成推荐员工'}};
 else if(url.pathname==='/topapi/processinstance/listids'){if(listFailure)throw new Error('SYNTHETIC_LIST_FAILURE');value={errcode:0,result:{list:lists.get(String(body.process_code))??[]}};}
 else throw new Error('SYNTHETIC_UNEXPECTED_PATH');
 return new Response(JSON.stringify(value));
};
const providers=createDingTalkProviders({scopeId,corpId,clientId:'synthetic-client',clientSecret:'synthetic-secret',agentId:'123',approvalTimeZone:'Asia/Shanghai'},{fetch:fetcher,socketFactory:()=>{const socket=new Socket();sockets.push(socket);queueMicrotask(()=>socket.open());return socket;}});
let app:Awaited<ReturnType<typeof createDevelopmentApplication>>,cookie:string,csrf:string;
beforeAll(async()=>{
 app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin,secureCookies:false,developmentKey:'synthetic-provider-wire-key-32-bytes',outboxQueue:'test.outbox.'+randomUUID(),approvalQueue:'test.approval.'+randomUUID(),personalData:integrationPersonalDataConfig(),approvals:{scopeId,corpId,activeKeyVersion:'test',encryptionKeys:{test:Buffer.alloc(32,104)},fingerprintKey:Buffer.alloc(32,105),provider:providers.approvals,stream:providers.stream}});
 const response=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId:adminId}});expect(response.statusCode).toBe(201);cookie=response.cookies.map(c=>`${c.name}=${c.value}`).join('; ');csrf=response.json<{csrfToken:string}>().csrfToken;
});
afterAll(async()=>{await app?.close();});
function write(path:string,body:object){return app.app.inject({method:'POST',url:'/api'+path,headers:{origin,cookie,'x-csrf-token':csrf,'idempotency-key':randomUUID()},payload:body});}
function fixture(status='COMPLETED'){
 const instanceId=randomUUID(),templateId=randomUUID(),eventId=randomUUID(),messageId=randomUUID();
 const frame={type:'EVENT',headers:{eventId,messageId,eventType:'bpms_instance_change',eventCorpId:corpId,time:String(Date.now())},data:JSON.stringify({processInstanceId:instanceId,processCode:templateId,type:'finish',result:'agree',privateMarker:'SYNTHETIC-PRIVATE-RAW'})};
 const raw={success:true,result:{originatorUserId:'synthetic-staff',createTime:'2026-10-01 09:00:00',status,result:'agree',formComponentValues:[{id:'period',name:'日期区间',componentType:'DDDateRangeField',value:JSON.stringify(['2060-10-01','2060-10-02','2'])},{id:'people',name:'名单',componentType:'TableField',value:JSON.stringify([{rowNumber:'raw-row-B',rowValue:[{key:'name',label:'姓名',value:'合成协议访客'},{key:'gender',label:'性别',value:'女'},{key:'phone',label:'手机',value:''}]}])}]}};
 forms.set(instanceId,raw);return{instanceId,templateId,frame,raw,event:decodeApprovalEvent(frame,{scopeId,corpId})};
}
async function mapping(templateId:string,enabled=true){await app.runtime.db.insertInto('approval_mapping').values({id:randomUUID(),scope_id:scopeId,template_id:templateId,enabled,mapping:asJson({templateId,enabled,fields:{dateRange:{key:'period'},table:{key:'people'}},columns:{name:{key:'name'},gender:{key:'gender'},phone:{key:'phone'},document:null},genderAliases:{male:['男'],female:['女']},dateFormat:'YYYY-MM-DD',referrerSource:'ACTUAL_SUBMITTER',documentType:'CN_ID'}),created_by:adminId,updated_by:adminId}).execute();}
async function box(id:string){return app.runtime.db.selectFrom('approval_inbox').selectAll().where('id','=',id).executeTakeFirstOrThrow();}
async function until(check:()=>boolean|Promise<boolean>){const end=performance.now()+10000;while(performance.now()<end){if(await check())return;await new Promise(resolve=>setTimeout(resolve,10));}throw new Error('SYNTHETIC_PROVIDER_DEADLINE');}
it.each([false,true])('APR-01 APR-08 IDC-04 raw Stream unknown/disabled=%s persists metadata before ACK and performs zero detail calls',async disabled=>{
 const f=fixture();if(disabled)await mapping(f.templateId,false);calls.splice(0);sockets.splice(0);connectEvent=f.frame;const runner=startApprovalStream(app.runtime,{reconnectDelayMs:10});
 try{await until(()=>sockets.some(socket=>socket.sent.some(ack=>ack.messageId===f.frame.headers.messageId&&ack.status==='SUCCESS')));
  const inbox=await app.runtime.db.selectFrom('approval_inbox').selectAll().where('scope_id','=',scopeId).where('instance_id','=',f.instanceId).executeTakeFirstOrThrow();await processApprovalInbox(app.runtime,inbox.id);
  expect(inbox).toMatchObject({processing_state:'IGNORED',reservation_id:null,source_revision_id:null});expect(await app.runtime.db.selectFrom('approval_event').selectAll().where('inbox_id','=',inbox.id).execute()).toEqual([expect.objectContaining({payload_revision_id:null,safe_error_code:'APPROVAL_TEMPLATE_IGNORED'})]);
  expect(await app.runtime.db.selectFrom('approval_payload_revision').select('id').where('inbox_id','=',inbox.id).execute()).toHaveLength(0);expect(calls.filter(call=>call.path!=='/v1.0/gateway/connections/open')).toEqual([]);
  expect(await app.runtime.db.selectFrom('outbox').select('id').where('topic','=','approval.attention').where('payload','@>',asJson({approvalId:inbox.id})).execute()).toHaveLength(0);expect(JSON.stringify(inbox)).not.toContain('SYNTHETIC-PRIVATE-RAW');
 }finally{connectEvent=undefined;await runner.stop();}
});
it('APR-03 APR-05 raw HTTP arrays enter unchanged core: last-night plus one, original source key, no order',async()=>{
 const f=fixture();await mapping(f.templateId);const {inboxId}=await acceptApprovalEvent(app.runtime,f.event);await processApprovalInbox(app.runtime,inboxId);const inbox=await box(inboxId);expect(inbox.processing_state).toBe('NEEDS_ACTION');expect(inbox.reservation_id).toBeNull();
 const response=await app.app.inject({url:'/api/approvals/'+inboxId,headers:{cookie}});expect(response.statusCode).toBe(200);expect(response.json()).toMatchObject({approval:{parsed:{during:{from:'2060-10-01',to:'2060-10-03'},referrer:'合成推荐员工'},reservation:null,rows:[{name:'合成协议访客'}]}});
 expect(await app.runtime.db.selectFrom('approval_row_map').select(['source_row_key','original_row_number']).where('inbox_id','=',inboxId).execute()).toEqual([{source_row_key:'raw-row-B',original_row_number:1}]);await acceptApprovalEvent(app.runtime,f.event);await processApprovalInbox(app.runtime,inboxId);expect((await box(inboxId)).reservation_id).toBe(inbox.reservation_id);
});
it('APR-01 APR-03 intermediate countersign AGREE creates no reservation or success notification',async()=>{const f=fixture('RUNNING');await mapping(f.templateId);const {inboxId}=await acceptApprovalEvent(app.runtime,f.event);await processApprovalInbox(app.runtime,inboxId);expect((await box(inboxId)).reservation_id).toBeNull();expect(await app.runtime.db.selectFrom('outbox').select('id').where('topic','=','reservation.created.from_approval').where('payload','@>',asJson({approvalId:inboxId})).execute()).toHaveLength(0);});
it('APR-08 Stream queue rollback returns LATER, outer worker reconnects and replay commits exactly once',async()=>{
 const f=fixture();await mapping(f.templateId);sockets.splice(0);connectEvent=f.frame;const send=vi.spyOn(app.runtime.boss,'send').mockRejectedValueOnce(new Error('SYNTHETIC_QUEUE_FAILURE')),runner=startApprovalStream(app.runtime,{reconnectDelayMs:10});
 try{await until(()=>sockets.some(socket=>socket.sent.some(ack=>ack.messageId===f.frame.headers.messageId&&ack.status==='SUCCESS')));expect(sockets[0]?.sent).toContainEqual({messageId:f.frame.headers.messageId,status:'LATER'});expect(sockets.length).toBeGreaterThanOrEqual(2);expect(await app.runtime.db.selectFrom('approval_event').select('id').where('scope_id','=',scopeId).where('event_id','=',f.event.eventId).execute()).toHaveLength(1);expect(await app.runtime.db.selectFrom('approval_inbox').select('id').where('scope_id','=',scopeId).where('instance_id','=',f.instanceId).execute()).toHaveLength(1);}finally{connectEvent=undefined;send.mockRestore();await runner.stop();}
});
it('APR-08 backfill filters current templates and failed raw list never advances cursor',async()=>{
 const enabled=fixture(),disabled=fixture();await mapping(enabled.templateId);await mapping(disabled.templateId,false);lists.set(enabled.templateId,[enabled.instanceId]);
 const response=await write('/approval-backfills',{from:'2026-10-01T00:00:00Z',to:'2026-10-04T00:00:00Z'});expect(response.statusCode).toBe(202);const id=response.json<{backfill:{id:string}}>().backfill.id;
 const before=await app.runtime.db.selectFrom('approval_backfill').selectAll().where('id','=',id).executeTakeFirstOrThrow();listFailure=true;try{await expect(processApprovalBackfill(app.runtime,id)).rejects.toThrow('APPROVAL_BACKFILL_RETRY');}finally{listFailure=false;}
 expect(await app.runtime.db.selectFrom('approval_backfill').selectAll().where('id','=',id).executeTakeFirstOrThrow()).toMatchObject({state:'FAILED',template_index:before.template_index,cursor_encrypted:before.cursor_encrypted,scanned_count:0});calls.splice(0);await processApprovalBackfill(app.runtime,id);const after=await app.runtime.db.selectFrom('approval_backfill').selectAll().where('id','=',id).executeTakeFirstOrThrow();expect(after.state).toBe('COMPLETED');expect(calls.filter(call=>call.path.endsWith('/listids')).some(call=>call.body.process_code===disabled.templateId)).toBe(false);expect(calls.some(call=>call.path==='/v1.0/workflow/processInstances')).toBe(false);
});

it('reports only this app’s live connection, safe failure reason and most recent Stream event', async () => {
 const status = async () => {
  const response = await app.app.inject({ url: '/api/approval-stream-status', headers: { cookie } });
  expect(response.statusCode).toBe(200);
  return response.json<{ state: string; lastEventAt: string | null; reason: string | null }>();
 };
 const f = fixture();
 sockets.splice(0);
 connectEvent = f.frame;
 const runner = startApprovalStream(app.runtime);
 try {
  await until(() => sockets.some(socket => socket.sent.some(ack => ack.messageId === f.frame.headers.messageId)));
  await until(async () => (await status()).state === 'CONNECTED');
  expect(await status()).toMatchObject({ reason: null, lastEventAt: expect.any(String) });
 } finally { connectEvent = undefined; await runner.stop(); }
 const lastEventAt = (await status()).lastEventAt;
 const failed = startApprovalStream(app.runtime, {
  provider: { async connect() { throw new Error('SYNTHETIC_PRIVATE_TICKET'); } },
 });
 try {
  await until(async () => (await status()).reason === '无法连接钉钉网关');
  expect(await status()).toEqual({ state: 'FAILED', reason: '无法连接钉钉网关', lastEventAt });
 } finally { await failed.stop(); }
 await app.runtime.pool.query("update approval_stream_status set connected=true, failure_reason=null, reported_at=now()-interval '1 minute' where scope_id=$1", [scopeId]);
 expect(await status()).toEqual({ state: 'FAILED', reason: '未收到后台服务的近期状态', lastEventAt });
});

async function subjectMapping(templateId:string,selector:{key:string}|{label:string}){
 const id=randomUUID(),response=await app.app.inject({method:'PUT',url:'/api/approval-mappings/'+id,headers:{origin,cookie,'x-csrf-token':csrf,'idempotency-key':randomUUID()},payload:{expectedVersion:0,mapping:{templateId,enabled:true,fields:{dateRange:{key:'period'},table:{key:'people'}},columns:{name:{key:'name'},gender:{key:'gender'},phone:{key:'phone'},document:null},genderAliases:{male:['男'],female:['女']},dateFormat:'YYYY-MM-DD',referrerSource:'ON_BEHALF_SUBJECT',onBehalfSubjectName:selector,documentType:'CN_ID'}}});
 expect(response.statusCode).toBe(200);expect(ApprovalMappingResponseSchema.parse(response.json()).mapping.onBehalfSubjectName).toEqual(selector);
}
it.each([{key:'represented-name'},{label:'被代提人姓名'}])('APR-06 raw wire explicit represented-name selector %j survives HTTP mapping and creates the intended referrer and bound source link',async selector=>{
 const f=fixture();f.raw.result.formComponentValues.push({id:'represented-name',name:'被代提人姓名',componentType:'TextField',value:'合成被代提法师'});await subjectMapping(f.templateId,selector);
 const {inboxId}=await acceptApprovalEvent(app.runtime,f.event);await processApprovalInbox(app.runtime,inboxId);const inbox=await box(inboxId);expect(inbox.processing_state).toBe('NEEDS_ACTION');
 const detail=await app.app.inject({url:'/api/approvals/'+inboxId,headers:{cookie}});expect(detail.statusCode).toBe(200);expect(ApprovalResponseSchema.parse(detail.json()).approval.parsed?.referrer).toBe('合成被代提法师');const url=new URL(ApprovalResponseSchema.parse(detail.json()).approval.parsed!.approvalLink!);expect(url.origin+url.pathname).toBe('https://aflow.dingtalk.com/dingtalk/mobile/homepage.htm');expect([...url.searchParams]).toEqual([['corpid',corpId],['procInstId',f.instanceId]]);expect(url.hash).toBe('#approval');
});
it('APR-06 missing represented-name fact allows safe draft correction without creating orders',async()=>{
 const f=fixture();await subjectMapping(f.templateId,{key:'missing-subject'});const {inboxId}=await acceptApprovalEvent(app.runtime,f.event);await processApprovalInbox(app.runtime,inboxId);const inbox=await box(inboxId);
 expect(inbox.processing_state).toBe('NEEDS_ACTION');expect(inbox.reservation_id).toBeNull();expect(inbox.issues).toContainEqual(expect.objectContaining({code:'APPROVAL_FIELD_MISSING',field:'referrer',blocks:'CREATE'}));
 const draftId=randomUUID(),created=await write('/approvals/'+inboxId+'/correction-drafts',{draftId,expectedInboxVersion:inbox.version});expect(created.statusCode).toBe(201);const draft=ApprovalCorrectionResponseSchema.parse(created.json()).draft;
 const saved=await app.app.inject({method:'PUT',url:'/api/approval-correction-drafts/'+draftId,headers:{origin,cookie,'x-csrf-token':csrf,'idempotency-key':randomUUID()},payload:{expectedInboxVersion:inbox.version,expectedDraftVersion:draft.version,payload:{...draft.payload,referrer:'合成人工确认推荐人',rows:draft.payload.rows.map(row=>({rowId:row.rowId,name:row.name,gender:row.gender,phone:row.phone,document:{action:'KEEP'}}))}}});expect(saved.statusCode).toBe(200);const correction=ApprovalCorrectionResponseSchema.parse(saved.json());expect(correction.canCreate).toBe(true);
 expect(correction.draft.payload.referrer).toBe('合成人工确认推荐人');
 await acceptApprovalEvent(app.runtime,f.event);await processApprovalInbox(app.runtime,inboxId);expect((await box(inboxId)).reservation_id).toBeNull();
});
