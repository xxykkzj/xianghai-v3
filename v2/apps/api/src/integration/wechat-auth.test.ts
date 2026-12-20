import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { createDevelopmentApplication } from '../dev-application.js';

const origin = 'http://127.0.0.1:5173';
let app: Awaited<ReturnType<typeof createDevelopmentApplication>>;
beforeAll(async () => {
  app = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: false,
    developmentKey: 'synthetic-mini-auth-development-key-32', outboxQueue: `hms.mini.${randomUUID()}` });
});
afterAll(async () => { await app?.close(); });
describe('HK-02 IAM-03 native login authority boundary', () => {
  it('HK-02 IAM-03: native login without a configured provider reports a structured unavailable result and never requires a forged browser Origin', async () => {
    const response = await app.app.inject({ method: 'POST', url: '/api/mini/auth/login', headers: { 'idempotency-key': randomUUID() }, payload: { code: 'synthetic-never-exchanged-code' } });
    expect(response.statusCode, response.body).toBe(503);
    expect(response.json()).toMatchObject({ code: 'WECHAT_UNAVAILABLE' });
  });
});

import { createWechatSimulator } from '@hms/simulators';
import { MiniLoginResponseSchema, MiniSessionResponseSchema, WechatInvitationResponseSchema } from '@hms/contracts';
import { SESSION_COOKIE, CSRF_COOKIE } from '../authentication.js';
import { digest } from '../security.js';
const provider=createWechatSimulator();
let enabled:Awaited<ReturnType<typeof createDevelopmentApplication>>;
type WebActor={id:string;cookie:string;csrf:string};
async function staff(role:'ADMIN'|'HOUSEKEEPING'|'FRONT_DESK'):Promise<WebActor>{
 const id=randomUUID(),token=randomUUID(),csrf=randomUUID();
 await enabled.runtime.db.transaction().execute(async db=>{await db.insertInto('staff').values({id,name:`合成员工${id.slice(0,8)}`,dingtalk_user_id:null}).execute();await db.insertInto('staff_role').values({staff_id:id,role}).execute();await db.insertInto('session').values({id:randomUUID(),staff_id:id,token_hash:digest(token),csrf_hash:digest(csrf),expires_at:new Date(Date.now()+3600000)}).execute();});
 return{id,csrf,cookie:`${SESSION_COOKIE}=${token}; ${CSRF_COOKIE}=${csrf}`};
}
function adminWrite(actor:WebActor,path:string,body:object,key=randomUUID()) {return enabled.app.inject({method:'POST',url:`/api${path}`,payload:body,headers:{origin,cookie:actor.cookie,'x-csrf-token':actor.csrf,'idempotency-key':key}});}
function nativeWrite(token:string,path:string,body:object,key=randomUUID()){return enabled.app.inject({method:'POST',url:`/api/mini${path}`,payload:body,headers:{authorization:`Bearer ${token}`,'idempotency-key':key}});}
async function login(openid=`synthetic-${randomUUID()}`){const code=provider.issueCode(openid),key=randomUUID();const response=await enabled.app.inject({method:'POST',url:'/api/mini/auth/login',payload:{code},headers:{'idempotency-key':key}});expect(response.statusCode,response.body).toBe(201);const result=MiniLoginResponseSchema.parse(response.json());if(result.state==='REAUTHENTICATE')throw new Error('SYNTHETIC_EXPECTED_FRESH_LOGIN');return{...result,code,key,openid};}
async function invite(admin:WebActor,target:WebActor){const key=randomUUID(),response=await adminWrite(admin,'/wechat/invitations',{staffId:target.id},key);expect(response.statusCode,response.body).toBe(201);const result=WechatInvitationResponseSchema.parse(response.json());expect(result.codeAvailable).toBe(true);return{...result,key};}
async function bound(role:'ADMIN'|'HOUSEKEEPING'|'FRONT_DESK'='HOUSEKEEPING'){
 const admin=await staff('ADMIN'),target=await staff(role),invitation=await invite(admin,target),who=await login(),key=randomUUID();
 const result=await nativeWrite(who.token,'/binding',{invitationCode:invitation.code!},key);expect(result.statusCode,result.body).toBe(200);return{admin,target,invitation,who,binding:result.json() as {bound:true;bindingId:string;staff:{id:string;name:string}},key};
}
beforeAll(async()=>{enabled=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin,secureCookies:false,developmentKey:'synthetic-mini-bound-development-key-32',outboxQueue:`hms.mini.bound.${randomUUID()}`,wechat:{appId:provider.appId,hmacKey:Buffer.alloc(32,91),provider}});});
afterAll(async()=>{await enabled?.close();});

describe('HK-02 HK-06 IAM-03 IAM-04 real native credential and binding lifecycle',()=>{
 it('HK-02: every issued invitation has exactly 600 seconds from one database timestamp despite application clock drift',async()=>{
  const admin=await staff('ADMIN'),target=await staff('HOUSEKEEPING');
  const before=(await sql<{now:Date}>`select clock_timestamp() as now`.execute(enabled.runtime.db)).rows[0]!.now;
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(Date.now()-86400000);
  try{
   const issued=await invite(admin,target);
   const after=(await sql<{now:Date}>`select clock_timestamp() as now`.execute(enabled.runtime.db)).rows[0]!.now;
   expect(Date.parse(issued.invitation.expiresAt)-Date.parse(issued.invitation.createdAt)).toBe(600000);
   expect(Date.parse(issued.invitation.createdAt)).toBeGreaterThanOrEqual(before.getTime());
   expect(Date.parse(issued.invitation.createdAt)).toBeLessThanOrEqual(after.getTime());
  }finally{vi.useRealTimers();}
 });
 it('HK-02: within ten database minutes binding succeeds, while at or beyond ten minutes it is rejected without consuming a binding',async()=>{
  const admin=await staff('ADMIN');
  for(const ageSeconds of [540,600,601]){
   const target=await staff('HOUSEKEEPING'),who=await login(),code=randomUUID().replaceAll('-','').padEnd(43,'x'),id=randomUUID();
   await sql`insert into invitation(id,staff_id,code_hmac,created_by,created_at,expires_at)
    select ${id},${target.id},${enabled.runtime.wechat!.fingerprint('invitation',code)},${admin.id},time.created,time.created+interval '10 minutes'
    from (select clock_timestamp()-make_interval(secs=>${ageSeconds}) as created) time`.execute(enabled.runtime.db);
   vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(Date.now()-86400000);
   try{
    const response=await nativeWrite(who.token,'/binding',{invitationCode:code});
    expect(response.statusCode).toBe(ageSeconds<600?200:409);
    const stored=await enabled.runtime.db.selectFrom('invitation').select(['consumed_at','consumed_binding_id']).where('id','=',id).executeTakeFirstOrThrow();
    if(ageSeconds<600){expect(stored.consumed_at).not.toBeNull();expect(stored.consumed_binding_id).not.toBeNull();}
    else{expect(response.json()).toMatchObject({code:'WECHAT_INVITATION_EXPIRED'});expect(stored).toEqual({consumed_at:null,consumed_binding_id:null});expect(await enabled.runtime.db.selectFrom('wechat_binding').select('id').where('staff_id','=',target.id).execute()).toEqual([]);}
   }finally{vi.useRealTimers();}
  }
 });
 it('HK-02: issuing another ten-minute invitation revokes the previous code and never replays a usable secret',async()=>{
  const admin=await staff('ADMIN'),target=await staff('HOUSEKEEPING'),first=await invite(admin,target),second=await invite(admin,target),who=await login();
  expect(first.invitation.id).not.toBe(second.invitation.id);
  expect(Date.parse(second.invitation.expiresAt)-Date.parse(second.invitation.createdAt)).toBe(600000);
  expect((await nativeWrite(who.token,'/binding',{invitationCode:first.code!})).json()).toMatchObject({code:'WECHAT_INVITATION_REVOKED'});
  expect((await nativeWrite(who.token,'/binding',{invitationCode:second.code!})).statusCode).toBe(200);
  const replay=await adminWrite(admin,'/wechat/invitations',{staffId:target.id},second.key);expect(replay.json()).toMatchObject({code:null,codeAvailable:false});
 });
 it('HK-02 IAM-03: invitation secrets are first-response only and every persistent receipt is safe',async()=>{
  const admin=await staff('ADMIN'),target=await staff('HOUSEKEEPING'),issued=await invite(admin,target);
  const replay=await adminWrite(admin,'/wechat/invitations',{staffId:target.id},issued.key);expect(replay.statusCode).toBe(201);expect(replay.json()).toMatchObject({code:null,codeAvailable:false,invitation:{id:issued.invitation.id}});
  const receipt=await enabled.app.inject({url:`/api/wechat/operations/${issued.key}`,headers:{cookie:admin.cookie}});expect(receipt.json()).toMatchObject({state:'COMPLETED',body:{code:null,codeAvailable:false}});
  const persisted=await enabled.runtime.db.selectFrom('idempotency').selectAll().where('actor_id','=',admin.id).execute();expect(JSON.stringify(persisted)).not.toContain(issued.code!);
  const conflict=await adminWrite(admin,'/wechat/invitations',{staffId:(await staff('HOUSEKEEPING')).id},issued.key);expect(conflict.statusCode).toBe(409);
 });
 it('HK-02 IAM-03: one-use login and binding promote the original bearer without persisting any credential',async()=>{
  const value=await bound();const session=await enabled.app.inject({url:'/api/mini/session',headers:{authorization:`Bearer ${value.who.token}`}});expect(session.statusCode,session.body).toBe(200);expect(MiniSessionResponseSchema.parse(session.json()).session.staff.id).toBe(value.target.id);
  const replay=await nativeWrite(value.who.token,'/binding',{invitationCode:value.invitation.code!},value.key);expect(replay.statusCode,replay.body).toBe(200);expect(replay.json()).toEqual(value.binding);
  const loginReplay=await enabled.app.inject({method:'POST',url:'/api/mini/auth/login',payload:{code:value.who.code},headers:{'idempotency-key':value.who.key}});expect(loginReplay.json()).toMatchObject({state:'REAUTHENTICATE'});expect(loginReplay.json()).not.toHaveProperty('token');
  const storage=JSON.stringify({invitations:await enabled.runtime.db.selectFrom('invitation').selectAll().where('staff_id','=',value.target.id).execute(),bindings:await enabled.runtime.db.selectFrom('wechat_binding').selectAll().where('staff_id','=',value.target.id).execute(),sessions:await enabled.runtime.db.selectFrom('mini_session').selectAll().where('binding_id','=',value.binding.bindingId).execute(),receipts:await enabled.runtime.db.selectFrom('idempotency').selectAll().where('actor_id','in',[value.admin.id,value.target.id]).execute(),audit:await enabled.runtime.db.selectFrom('audit_event').selectAll().where('actor_id','in',[value.admin.id,value.target.id]).execute()});
  for(const secret of [value.who.token,value.who.code,value.who.openid,value.invitation.code!])expect(storage).not.toContain(secret);
  const fresh=await login(value.who.openid);expect(fresh.state).toBe('BOUND');
 });
 it('HK-06 IAM-03: native scope never grants web data or repair authority even when the employee is an administrator',async()=>{
  const value=await bound('ADMIN');const headers={authorization:`Bearer ${value.who.token}`};
  const session=await enabled.app.inject({url:'/api/mini/session',headers});const capabilities=MiniSessionResponseSchema.parse(session.json()).session.capabilities;expect(capabilities).not.toContain('tasks.maintenance.complete');expect(capabilities).not.toContain('reservations.read');
  for(const path of ['/api/reservations','/api/staff','/api/wechat/bindings','/api/operations/health']){const response=await enabled.app.inject({url:path,headers});expect([401,403],response.body).toContain(response.statusCode);}
  const cookieOnly=await enabled.app.inject({url:'/api/mini/session',headers:{cookie:value.admin.cookie}});expect(cookieOnly.statusCode).toBe(401);
  const unbound=await login();const tasks=await enabled.app.inject({url:'/api/mini/tasks',headers:{authorization:`Bearer ${unbound.token}`}});expect(tasks.statusCode).toBe(403);expect(tasks.json()).toMatchObject({code:'MINI_BINDING_REQUIRED'});
 });
 it('HK-02 IAM-03: two WeChat identities racing the same invitation produce one binding and safe repeat rejection',async()=>{
  const admin=await staff('ADMIN'),target=await staff('HOUSEKEEPING'),issued=await invite(admin,target),one=await login(),two=await login();
  const responses=await Promise.all([one,two].map(who=>nativeWrite(who.token,'/binding',{invitationCode:issued.code!})));expect(responses.map(r=>r.statusCode).sort()).toEqual([200,409]);
  const rows=await enabled.runtime.db.selectFrom('wechat_binding').select('id').where('staff_id','=',target.id).where('revoked_at','is',null).execute();expect(rows).toHaveLength(1);
  const success=responses[0]!.statusCode===200?one:two;const second=await nativeWrite(success.token,'/binding',{invitationCode:issued.code!});expect(second.statusCode).toBe(409);expect(second.json()).toMatchObject({code:'WECHAT_INVITATION_USED'});
 });
 it('HK-02 IAM-03: one WeChat identity cannot concurrently bind two employees',async()=>{
  const admin=await staff('ADMIN'),targets=await Promise.all([staff('HOUSEKEEPING'),staff('HOUSEKEEPING')]),invites=await Promise.all(targets.map(target=>invite(admin,target))),openid=`synthetic-shared-${randomUUID()}`;
  const people=await Promise.all([login(openid),login(openid)]);const responses=await Promise.all(people.map((person,i)=>nativeWrite(person.token,'/binding',{invitationCode:invites[i]!.code!})));expect(responses.map(r=>r.statusCode).sort()).toEqual([200,409]);
  expect(await enabled.runtime.db.selectFrom('wechat_binding').select('id').where('staff_id','in',targets.map(t=>t.id)).where('revoked_at','is',null).execute()).toHaveLength(1);
 });
 it('HK-02 IAM-04: admin unlink revokes mini sessions and old binding receipts while preserving the web session',async()=>{
  const value=await bound();const revoked=await adminWrite(value.admin,`/wechat/bindings/${value.binding.bindingId}/revoke`,{expectedVersion:1,confirmed:true});expect(revoked.statusCode,revoked.body).toBe(200);
  const old=await enabled.app.inject({url:'/api/mini/session',headers:{authorization:`Bearer ${value.who.token}`}});expect(old.statusCode).toBe(401);
  const replay=await nativeWrite(value.who.token,'/binding',{invitationCode:value.invitation.code!},value.key);expect(replay.statusCode).toBe(401);
  const web=await enabled.app.inject({url:'/api/session',headers:{cookie:value.target.cookie}});expect(web.statusCode).toBe(200);
  const fresh=await login(value.who.openid);expect(fresh.state).toBe('UNBOUND');
 });
 it('HK-06 IAM-04: role withdrawal and disabled staff are enforced on the next native request',async()=>{
  const value=await bound();await enabled.runtime.db.deleteFrom('staff_role').where('staff_id','=',value.target.id).execute();
  const session=await enabled.app.inject({url:'/api/mini/session',headers:{authorization:`Bearer ${value.who.token}`}});expect(session.statusCode).toBe(200);expect(session.json().session.capabilities).toEqual(['session.read']);
  const tasks=await enabled.app.inject({url:'/api/mini/tasks',headers:{authorization:`Bearer ${value.who.token}`}});expect(tasks.statusCode).toBe(403);
  await enabled.runtime.db.updateTable('staff').set({status:'DISABLED'}).where('id','=',value.target.id).execute();const disabled=await enabled.app.inject({url:'/api/mini/session',headers:{authorization:`Bearer ${value.who.token}`}});expect(disabled.statusCode).toBe(403);expect(disabled.json()).toMatchObject({code:'STAFF_DISABLED'});
 });
 it('HK-02 IAM-03: revoked and expired invitations never consume a binding',async()=>{
  const admin=await staff('ADMIN'),target=await staff('HOUSEKEEPING'),issued=await invite(admin,target),who=await login();
  expect((await adminWrite(admin,`/wechat/invitations/${issued.invitation.id}/revoke`,{confirmed:true})).statusCode).toBe(200);
  expect((await nativeWrite(who.token,'/binding',{invitationCode:issued.code!})).json()).toMatchObject({code:'WECHAT_INVITATION_REVOKED'});
  const oldCode='s'.repeat(43),oldCreatedAt=new Date(Date.now()-7200000);await enabled.runtime.db.insertInto('invitation').values({id:randomUUID(),staff_id:target.id,created_by:admin.id,code_hmac:enabled.runtime.wechat!.fingerprint('invitation',oldCode),created_at:oldCreatedAt,expires_at:new Date(oldCreatedAt.getTime()+600000)}).execute();
  expect((await nativeWrite(who.token,'/binding',{invitationCode:oldCode})).json()).toMatchObject({code:'WECHAT_INVITATION_EXPIRED'});
  expect(await enabled.runtime.db.selectFrom('wechat_binding').select('id').where('staff_id','=',target.id).execute()).toEqual([]);
 });
 it('IAM-03 HK-02: code reuse and forged client-selected identities are rejected; logout only audits once',async()=>{
  const value=await bound();const reused=await enabled.app.inject({method:'POST',url:'/api/mini/auth/login',payload:{code:value.who.code},headers:{'idempotency-key':randomUUID()}});expect(reused.statusCode).toBe(401);
  const forged=await enabled.app.inject({method:'POST',url:'/api/mini/auth/login',payload:{code:'synthetic-forged',openid:'synthetic-own',staffId:value.admin.id},headers:{'idempotency-key':randomUUID()}});expect(forged.statusCode).toBe(400);
  const key=randomUUID();expect((await nativeWrite(value.who.token,'/logout',{},key)).statusCode).toBe(200);expect((await nativeWrite(value.who.token,'/logout',{},key)).statusCode).toBe(200);
  expect(await enabled.runtime.db.selectFrom('audit_event').select('id').where('actor_id','=',value.target.id).where('action','=','mini.session.ended').execute()).toHaveLength(1);
 });
 it('HK-02 IAM-03: server clock drift cannot make an invitation consumed before its database creation or revive an expired session',async()=>{
  const admin=await staff('ADMIN'),target=await staff('HOUSEKEEPING'),issued=await invite(admin,target),realNow=Date.now();
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(realNow-10*60000);
  try{
   const who=await login(),response=await nativeWrite(who.token,'/binding',{invitationCode:issued.code!});expect(response.statusCode,response.body).toBe(200);
   const stored=await enabled.runtime.db.selectFrom('invitation').select(['created_at','consumed_at']).where('id','=',issued.invitation.id).executeTakeFirstOrThrow();
   expect(stored.consumed_at!.getTime()).toBeGreaterThanOrEqual(stored.created_at.getTime());
   const token='a'.repeat(64),hash=enabled.runtime.wechat!.fingerprint('code',randomUUID());
   await enabled.runtime.db.insertInto('mini_session').values({id:randomUUID(),token_hash:digest(token),code_hmac:hash,openid_hmac:enabled.runtime.wechat!.fingerprint('openid',`synthetic-expired-${randomUUID()}`),binding_id:null,purpose:'BIND',created_at:new Date(realNow-120000),expires_at:new Date(realNow-60000)}).execute();
   const expired=await enabled.app.inject({url:'/api/mini/session',headers:{authorization:`Bearer ${token}`}});expect(expired.statusCode,expired.body).toBe(401);expect(expired.json()).toMatchObject({code:'SESSION_EXPIRED'});
  }finally{vi.useRealTimers();}
 });

 it.each(['SESSION','LOGIN'])('HK-06 IDC-02: legacy staff names containing synthetic sensitive text are safely projected on %s',async path=>{
  const value=await bound();const syntheticPhone='13800138000';
  await enabled.runtime.db.updateTable('staff').set({name:`合成员工 ${syntheticPhone}`}).where('id','=',value.target.id).execute();
  const response=path==='SESSION'
   ? await enabled.app.inject({url:'/api/mini/session',headers:{authorization:`Bearer ${value.who.token}`}})
   : await enabled.app.inject({method:'POST',url:'/api/mini/auth/login',payload:{code:provider.issueCode(value.who.openid)},headers:{'idempotency-key':randomUUID()}});
  expect(response.statusCode,response.body).toBe(path==='SESSION'?200:201);
  const session=path==='SESSION'?MiniSessionResponseSchema.parse(response.json()).session:MiniLoginResponseSchema.parse(response.json());
  expect(JSON.stringify(session)).not.toContain(syntheticPhone);
 });

});
