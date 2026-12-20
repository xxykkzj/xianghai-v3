import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { createDatabase } from '@hms/db';
import { assertActualDatabase, inspectDatabaseUrl } from '@hms/db/safety';
import { createDevelopmentApplication } from '../../apps/api/src/dev-application.js';
import { startOutboxWorker } from '../../apps/api/src/outbox.js';
import { startStayRuleWorker } from '../../apps/api/src/stay-rules.js';
import type { PersonalDataConfig } from '../../apps/api/src/personal-data.js';
import { allowRequest, assertMiniUatConfiguration, canonicalPath, localAddresses } from './config.js';
import { createUatIssuer, requireUatKey, UatRequestFailure, windowBudget } from './issuer.js';
export interface MiniUatOptions { connectionString:string; databasePurpose:'TEST'|'UAT'; markerToken:string; mode:string; host:string; port:number; uatKey:string; developmentKey:string; wechatHmacKey:string; personalData?:PersonalDataConfig; logSink?:(entry:Record<string,unknown>)=>void }
async function assertSyntheticDatabase(options:MiniUatOptions) {
 const purpose=options.databasePurpose==='TEST'?'test':'uat',url=new URL(options.connectionString);
 if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||(purpose==='test'&&process.env['NODE_ENV']!=='test'))throw new Error('MINI_UAT_DATABASE_REJECTED');
 const expected=inspectDatabaseUrl(options.connectionString,purpose),db=createDatabase(options.connectionString);
 try{const c=await db.pool.connect();try{await assertActualDatabase(c,expected.database,purpose);}finally{c.release();}
  const marker=await db.db.selectFrom('environment_marker').select('purpose').where('singleton','=',true).executeTakeFirst();
  if(marker?.purpose!==options.databasePurpose)throw new Error('MINI_UAT_MARKER_REQUIRED');
  const audit=await db.db.selectFrom('audit_event').select('id').where('action','=',purpose==='test'?'SYNTHETIC_TEST_SEED':'SYNTHETIC_UAT_IMPORT').where('entity_type','=','environment').where('entity_id','=',options.databasePurpose).executeTakeFirst();
  const staff=await db.db.selectFrom('staff').select('name').where('id','=','00000000-0000-4000-8000-000000000001').executeTakeFirst();
  if(!audit||staff?.name!=='合成管理员')throw new Error('MINI_UAT_SYNTHETIC_PROVENANCE_REQUIRED');
 }finally{await db.destroy();}
}
async function readBody(request:IncomingMessage,limit:number) {
 const chunks:Buffer[]=[];let length=0;
 for await(const chunk of request){const buffer=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk as Uint8Array);length+=buffer.length;if(length>limit)throw new UatRequestFailure(413,'VALIDATION_ERROR','请求超过合成 UAT 安全上限。');chunks.push(buffer);}
 return Buffer.concat(chunks);
}
function fail(reply:ServerResponse,failure:UatRequestFailure) {reply.writeHead(failure.status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});reply.end(JSON.stringify({code:failure.code,message:failure.safeMessage,requestId:randomUUID()}));}
async function closeServer(server:Server){if(!server.listening)return;server.closeIdleConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
export async function createMiniUatServer(options:MiniUatOptions) {
 const locals=localAddresses();assertMiniUatConfiguration(options,locals);
 if(!Number.isInteger(options.port)||options.port<0||options.port>65535||[18888,18889,5173].includes(options.port)||(options.port===0&&options.databasePurpose!=='TEST'))throw new Error('MINI_UAT_PORT_REJECTED');
 if(!/^[a-f0-9]{64}$/.test(options.wechatHmacKey)||new Set([options.uatKey,options.wechatHmacKey,options.developmentKey,options.markerToken]).size!==4)throw new Error('MINI_UAT_INDEPENDENT_KEYS_REQUIRED');
 await assertSyntheticDatabase(options);
 const issuer=createUatIssuer(options.uatKey),budget=windowBudget(600);
 const application=await createDevelopmentApplication({connectionString:options.connectionString,markerToken:options.markerToken,origin:'http://127.0.0.1:5175',secureCookies:false,developmentKey:options.developmentKey,wechat:{appId:issuer.appId,hmacKey:Buffer.from(options.wechatHmacKey,'hex'),provider:issuer},...(options.databasePurpose==='TEST'?{outboxQueue:`hms.mini.uat.${randomUUID()}`}:{scheduledJobs:true}),...(options.personalData?{personalData:options.personalData}:{}),...(options.logSink?{logSink:options.logSink}:{})});
 const servers:Server[]=[];let inFlight=0;
 const handler=async(request:IncomingMessage,reply:ServerResponse)=>{
  if(inFlight>=32){fail(reply,new UatRequestFailure(429,'UAT_RATE_LIMITED','合成 UAT 同时请求过多，请稍后重试。'));return;}
  inFlight++;
  try{
   if(!budget())throw new UatRequestFailure(429,'UAT_RATE_LIMITED','合成 UAT 请求过于频繁，请稍后重试。');
   let path:string;try{path=canonicalPath(request.url??'');}catch{throw new UatRequestFailure(400,'VALIDATION_ERROR','请求路径无效。');}
   if(!allowRequest(path,request.socket.remoteAddress??'',locals))throw new UatRequestFailure(403,'UAT_LOCAL_ONLY','该入口仅供本机操作。');
   if(path==='/api/mini-uat/code'){
    if(request.method!=='POST')throw new UatRequestFailure(405,'VALIDATION_ERROR','请使用 POST 领取合成登录码。');
    // Verify key before consuming a body; no request body, code, header or provider error is logged.
    const access=request.headers['x-hms-mini-uat-key'];requireUatKey(options.uatKey,access);
    let input:unknown;try{input=JSON.parse((await readBody(request,1024)).toString('utf8'));}catch(error){if(error instanceof UatRequestFailure)throw error;throw new UatRequestFailure(400,'VALIDATION_ERROR','请提供本次安装的随机 UUID。');}
    const result=await issuer.issue(access,input);reply.writeHead(200,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});reply.end(JSON.stringify(result));return;
   }
   const method=request.method;if(!['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'].includes(method??''))throw new UatRequestFailure(405,'VALIDATION_ERROR','请求方法无效。');
   const body=await readBody(request,3*1024*1024),headers={...request.headers};delete headers['x-hms-mini-uat-key'];delete headers['connection'];delete headers['transfer-encoding'];
   const response=await application.app.inject({method:method as 'GET'|'HEAD'|'POST'|'PUT'|'PATCH'|'DELETE'|'OPTIONS',url:request.url!,headers,...(body.length?{payload:body}:{}),remoteAddress:request.socket.remoteAddress??'127.0.0.1'});
   reply.writeHead(response.statusCode,response.headers);reply.end(response.rawPayload);
  }catch(error){if(!reply.headersSent)fail(reply,error instanceof UatRequestFailure?error:new UatRequestFailure(500,'INTERNAL_ERROR','合成 UAT 请求处理失败。'));else reply.end();}finally{inFlight--;}
 };
 try{
  let boundPort=options.port;
  for(const host of [...new Set(['127.0.0.1',options.host])]){const server=createServer({maxHeaderSize:8192,requestTimeout:10000,headersTimeout:10000},(request,reply)=>{void handler(request,reply);});servers.push(server);server.listen({host,port:boundPort});await once(server,'listening');const actual=server.address();if(actual&&typeof actual!=='string')boundPort=actual.port;}
  if(options.databasePurpose==='UAT'){await startOutboxWorker(application.runtime);await startStayRuleWorker(application.runtime);}
  const address=servers[0]!.address();if(!address||typeof address==='string')throw new Error('MINI_UAT_LISTENER_FAILED');
  let closed=false;return{application,baseUrl:`http://${options.host==='::1'?'[::1]':options.host}:${address.port}`,localBaseUrl:`http://127.0.0.1:${address.port}`,close:async()=>{if(closed)return;closed=true;try{await Promise.all(servers.map(closeServer));}finally{await application.close();}}};
 }catch(error){await Promise.all(servers.map(closeServer));await application.close();throw error;}
}
