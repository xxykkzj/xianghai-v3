import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { createDevelopmentApplication } from '../dev-application.js';
import { createApplication } from '../application.js';
const origin='http://127.0.0.1:5173';
let dev:Awaited<ReturnType<typeof createDevelopmentApplication>>,production:Awaited<ReturnType<typeof createApplication>>;
beforeAll(async()=>{dev=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin,secureCookies:false,developmentKey:'synthetic-dingtalk-dev-32-char-key'});production=await createApplication({connectionString:inject('databaseUrl'),origin,secureCookies:false});});
afterAll(async()=>{await dev?.close();await production?.close();});
it('IAM-01: local synthetic code drives the same H5 and PC login API without granting new roles',async()=>{
 for(const flow of ['H5_SILENT','PC_OAUTH']){
  const issued=await dev.app.inject({method:'POST',url:'/api/dev/dingtalk/code',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId:'00000000-0000-4000-8000-000000000002',flow}});
  expect(issued.statusCode,issued.body).toBe(201);
  const challenge=await dev.app.inject({method:'POST',url:'/api/auth/dingtalk/challenges',headers:{origin,'idempotency-key':randomUUID()},payload:{flow}});
  expect(challenge.statusCode,challenge.body).toBe(201);
  const value=challenge.json<{challenge:{id:string;state:string}}>().challenge;
  const login=await dev.app.inject({method:'POST',url:'/api/auth/dingtalk/exchange',headers:{origin,'idempotency-key':randomUUID(),cookie:challenge.cookies.map(c=>c.name+'='+c.value).join('; ')},payload:{challengeId:value.id,state:value.state,code:issued.json<{code:string}>().code}});
  expect(login.statusCode,login.body).toBe(201);
  expect(login.json()).toMatchObject({state:'AUTHENTICATED',session:{staff:{id:'00000000-0000-4000-8000-000000000002'},roles:['FRONT_DESK']}});
 }
});
it('IAM-01: issuance is same-origin, whitelist-only, bounded and cannot redeliver codes; production route stays absent',async()=>{
 const key=randomUUID(),payload={staffId:'00000000-0000-4000-8000-000000000001',flow:'PC_OAUTH'};
 const issue=()=>dev.app.inject({method:'POST',url:'/api/dev/dingtalk/code',headers:{origin,'idempotency-key':key},payload});
 expect((await issue()).statusCode).toBe(201);const replay=await issue();expect(replay.statusCode).toBe(409);expect(replay.body).not.toContain('synthetic-');
 expect((await dev.app.inject({method:'POST',url:'/api/dev/dingtalk/code',headers:{origin,'idempotency-key':randomUUID()},payload:{...payload,staffId:randomUUID()}})).statusCode).toBe(400);
 expect((await dev.app.inject({method:'POST',url:'/api/dev/dingtalk/code',headers:{origin:'https://untrusted.invalid','idempotency-key':randomUUID()},payload})).statusCode).toBe(403);
 expect((await production.app.inject({method:'POST',url:'/api/dev/dingtalk/code',headers:{origin,'idempotency-key':randomUUID()},payload})).statusCode).toBe(404);
});
