import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { DingTalkChallengeResponseSchema, DingTalkExchangeResponseSchema, type DingTalkFlow } from '@hms/contracts';
import { createDingTalkIdentitySimulator } from '@hms/simulators';
import { createApplication } from '../application.js';
const origin='http://127.0.0.1:5173',scopeId='synthetic-login-scope',corpId='synthetic-login-corp';
const simulator=createDingTalkIdentitySimulator();
const options={origin,secureCookies:false,dingtalk:{scopeId,corpId,clientId:'synthetic-client',environment:'SYNTHETIC' as const,fingerprintKey:Buffer.alloc(32,44),provider:simulator.provider}};
let handle:Awaited<ReturnType<typeof createApplication>>,unconfigured:Awaited<ReturnType<typeof createApplication>>;
beforeAll(async()=>{handle=await createApplication({...options,connectionString:inject('databaseUrl')});unconfigured=await createApplication({origin,secureCookies:false,connectionString:inject('databaseUrl')});});
afterAll(async()=>{await handle?.close();await unconfigured?.close();});
async function challenge(flow:DingTalkFlow='H5_SILENT',key=randomUUID()){
 const result=await handle.app.inject({method:'POST',url:'/api/auth/dingtalk/challenges',headers:{origin,'idempotency-key':key},payload:{flow}});
 expect(result.statusCode,result.body).toBe(201);
 return {key,value:DingTalkChallengeResponseSchema.parse(result.json()).challenge,cookie:result.cookies.map(c=>c.name+'='+c.value).join('; '),response:result};
}
function exchange(c:Awaited<ReturnType<typeof challenge>>,code:string,key=randomUUID(),cookie=c.cookie,state=c.value.state){
 return handle.app.inject({method:'POST',url:'/api/auth/dingtalk/exchange',headers:{origin,cookie,'idempotency-key':key},payload:{challengeId:c.value.id,state,code}});
}
const issue=(flow:DingTalkFlow='H5_SILENT',userId=randomUUID(),organization=corpId)=>simulator.issue(scopeId,flow,{corpId:organization,userId,displayName:'合成钉钉员工'});
describe('IAM-01 IAM-04 M0-N1 DingTalk real HTTP/PG authentication',()=>{
 it('fails closed without configuration and rejects client-directed redirects',async()=>{
  expect((await unconfigured.app.inject('/api/auth/dingtalk/config')).json()).toMatchObject({configured:false,environment:'UNCONFIGURED'});
  expect((await unconfigured.app.inject({method:'POST',url:'/api/auth/dingtalk/challenges',headers:{origin,'idempotency-key':randomUUID()},payload:{flow:'PC_OAUTH'}})).statusCode).toBe(503);
  expect((await handle.app.inject({method:'POST',url:'/api/auth/dingtalk/challenges',headers:{origin,'idempotency-key':randomUUID()},payload:{flow:'PC_OAUTH',redirectUri:'https://untrusted.invalid'}})).statusCode).toBe(400);
 });
 it.each(['H5_SILENT','PC_OAUTH'] as const)('%s creates unknown staff pending roles and never persists usable session/state/code',async flow=>{
  const c=await challenge(flow),code=issue(flow).code;
  const response=await exchange(c,code);expect(response.statusCode,response.body).toBe(201);
  const body=DingTalkExchangeResponseSchema.parse(response.json());expect(body.state).toBe('AUTHENTICATED');if(body.state!=='AUTHENTICATED')throw new Error('EXPECTED_SESSION');
  expect(body.session.roles).toEqual([]);expect(body.session.capabilities).toEqual(['session.read']);
  expect(response.cookies.filter(v=>['hms_session','hms_csrf'].includes(v.name)).every(v=>v.httpOnly)).toBe(true);
  const identity=await handle.runtime.db.selectFrom('dingtalk_identity').selectAll().where('staff_id','=',body.session.staff.id).executeTakeFirstOrThrow();
  expect(identity.corp_id).toBe(corpId);
  const attempts=await handle.runtime.db.selectFrom('dingtalk_login_attempt').selectAll().where('challenge_id','=',c.value.id).execute();
  const stored=JSON.stringify({attempts,challenges:await handle.runtime.db.selectFrom('dingtalk_login_challenge').selectAll().where('id','=',c.value.id).execute(),sessions:await handle.runtime.db.selectFrom('session').selectAll().where('staff_id','=',body.session.staff.id).execute(),receipts:await handle.runtime.db.selectFrom('idempotency').selectAll().where('actor_id','=',body.session.staff.id).execute()});
  for(const secret of [code,c.value.state,body.session.csrfToken,...response.cookies.map(v=>v.value)])expect(stored).not.toContain(secret);
  expect(attempts).toHaveLength(1);expect(attempts[0]?.state).toBe('SUCCEEDED');
 });
 it('concurrent duplicate exchange calls provider once and replays only reauthentication without cookies',async()=>{
  const c=await challenge(),code=issue().code,key=randomUUID(),before=simulator.calls();
  const responses=await Promise.all(Array.from({length:8},()=>exchange(c,code,key)));
  expect(responses.filter(r=>r.statusCode===201)).toHaveLength(1);
  for(const r of responses.filter(r=>r.statusCode!==201)){expect(r.statusCode,r.body).toBe(200);expect(r.json()).toEqual({state:'REAUTHENTICATE',message:'请重新发起钉钉登录。'});expect(r.cookies).toHaveLength(0);}
  expect(simulator.calls()-before).toBe(1);
 });
 it('wrong browser/state is rejected before provider I/O, and one state cannot be replayed with a fresh code',async()=>{
  const c=await challenge(),code=issue().code,before=simulator.calls();
  expect((await exchange(c,code,randomUUID(),'')).statusCode).toBe(401);
  expect((await exchange(c,code,randomUUID(),c.cookie,'x'.repeat(64))).statusCode).toBe(401);
  expect(simulator.calls()).toBe(before);
  expect((await exchange(c,code)).statusCode).toBe(201);
  const replay=await exchange(c,issue().code);expect(replay.statusCode).toBe(200);expect(replay.json()).toMatchObject({state:'REAUTHENTICATE'});expect(replay.cookies).toHaveLength(0);
  expect(simulator.calls()-before).toBe(1);
 });
 it('a different corporation is refused and does not create or grant a staff identity',async()=>{
  const c=await challenge(),before=await handle.runtime.db.selectFrom('dingtalk_identity').select('id').execute();
  const response=await exchange(c,issue('H5_SILENT',randomUUID(),'synthetic-other-corp').code);
  expect(response.statusCode,response.body).toBe(403);expect(response.cookies).toHaveLength(0);
  expect(await handle.runtime.db.selectFrom('dingtalk_identity').select('id').execute()).toHaveLength(before.length);
 });
 it('disabled mapped staff cannot be recreated or sign in with a fresh code',async()=>{
  const userId=randomUUID(),first=await exchange(await challenge(),issue('H5_SILENT',userId).code);expect(first.statusCode).toBe(201);
  const id=first.json<{session:{staff:{id:string}}}>().session.staff.id;
  await handle.runtime.db.updateTable('staff').set({status:'DISABLED'}).where('id','=',id).execute();
  const response=await exchange(await challenge(),issue('H5_SILENT',userId).code);expect(response.statusCode,response.body).toBe(403);
  expect(await handle.runtime.db.selectFrom('dingtalk_identity').selectAll().where('corp_id','=',corpId).where('user_id','=',userId).execute()).toHaveLength(1);
 });
 it('a replayed challenge UUID does not redeliver state or browser cookies',async()=>{
  const c=await challenge();const response=await handle.app.inject({method:'POST',url:'/api/auth/dingtalk/challenges',headers:{origin,'idempotency-key':c.key},payload:{flow:'H5_SILENT'}});
  expect(response.statusCode).toBe(409);expect(response.json()).toMatchObject({code:'DINGTALK_REAUTHENTICATE'});expect(response.cookies).toHaveLength(0);expect(response.body).not.toContain(c.value.state);
 });
});

it('IAM-01 INV-G: one operation UUID cannot concurrently authorize two different challenges',async()=>{
 const [one,two]=await Promise.all([challenge(),challenge()]);const key=randomUUID(),before=simulator.calls();
 const results=await Promise.all([exchange(one,issue().code,key),exchange(two,issue().code,key)]);
 expect(results.map(r=>r.statusCode).sort()).toEqual([201,409]);
 expect(simulator.calls()-before).toBe(1);
});
it('IAM-01 M0-N1: reused provider code under another challenge is never exchanged twice',async()=>{
 const first=await challenge(),second=await challenge(),code=issue().code,before=simulator.calls();
 const results=await Promise.all([exchange(first,code),exchange(second,code)]);
 expect(results.filter(r=>r.statusCode===201)).toHaveLength(1);
 expect(results.filter(r=>r.statusCode===200).every(r=>r.cookies.length===0&&r.json<{state:string}>().state==='REAUTHENTICATE')).toBe(true);
 expect(simulator.calls()-before).toBe(1);
});
it('IAM-01 INV-H: session insertion failure rolls back discovered staff and records a terminal safe attempt',async()=>{
 const {sql}=await import('kysely');
 await sql.raw("CREATE FUNCTION m6_test_login_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF EXISTS(SELECT 1 FROM staff WHERE id=NEW.staff_id AND name='合成登录回滚') THEN RAISE EXCEPTION 'SYNTHETIC_LOGIN_FAILURE' USING ERRCODE='23514'; END IF; RETURN NEW; END $$; CREATE TRIGGER m6_test_login_failure BEFORE INSERT ON session FOR EACH ROW EXECUTE FUNCTION m6_test_login_failure()").execute(handle.runtime.db);
 const c=await challenge(),key=randomUUID(),userId=randomUUID();
 try{
  const issued=simulator.issue(scopeId,'H5_SILENT',{corpId,userId,displayName:'合成登录回滚'});
  const response=await exchange(c,issued.code,key);expect(response.statusCode,response.body).toBe(500);expect(response.cookies).toHaveLength(0);expect(response.body).not.toContain(issued.code);
  expect(await handle.runtime.db.selectFrom('staff').select('id').where('name','=','合成登录回滚').execute()).toHaveLength(0);
  expect(await handle.runtime.db.selectFrom('dingtalk_identity').select('id').where('user_id','=',userId).execute()).toHaveLength(0);
  expect(await handle.runtime.db.selectFrom('dingtalk_login_attempt').select(['state','failure_code']).where('id','=',key).executeTakeFirstOrThrow()).toEqual({state:'FAILED',failure_code:'INTERNAL_ERROR'});
 }finally{await sql.raw('DROP TRIGGER m6_test_login_failure ON session; DROP FUNCTION m6_test_login_failure()').execute(handle.runtime.db);}
});
