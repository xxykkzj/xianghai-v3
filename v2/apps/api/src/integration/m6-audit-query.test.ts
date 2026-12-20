import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { SessionResponseSchema } from '@hms/contracts';
import { createDevelopmentApplication } from '../dev-application.js';
const origin='http://127.0.0.1:5173';
let app:Awaited<ReturnType<typeof createDevelopmentApplication>>;
let adminCookie='',frontCookie='',csrf='';
beforeAll(async()=>{
 app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin,secureCookies:false,developmentKey:'synthetic-m6-audit-query-key-32-bytes'});
 for(const [id,isAdmin] of [['00000000-0000-4000-8000-000000000001',true],['00000000-0000-4000-8000-000000000002',false]] as const) {
  const logged=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId:id}});
  expect(logged.statusCode).toBe(201);const cookie=logged.cookies.map(c=>c.name+'='+c.value).join('; ');
  if(isAdmin){adminCookie=cookie;csrf=SessionResponseSchema.parse(logged.json()).csrfToken;}else frontCookie=cookie;
 }
});
afterAll(async()=>{if(app){await app.runtime.db.deleteFrom('notification_settings').execute();await app.runtime.db.deleteFrom('notification_template').where('topic','=','RULE_FAILURE').execute();await app.close();}});
it('OPS-01 NTF-01: changed configuration audit is queryable by its real singleton or template identity',async()=>{
 const settings=(await app.app.inject({url:'/api/notification-settings',headers:{cookie:adminCookie}})).json<{settings:{version:number}}>();
 const templateList=(await app.app.inject({url:'/api/notification-templates',headers:{cookie:adminCookie}})).json<{templates:{topic:string;version:number}[]}>();
 for(const [url,payload,entity] of [
  ['/api/notification-settings',{expectedVersion:settings.settings.version,recipientStaffIds:[]},'notification_settings/singleton'],
  ['/api/notification-templates/RULE_FAILURE',{expectedVersion:templateList.templates.find(t=>t.topic==='RULE_FAILURE')!.version,enabled:true,text:'合成规则：{{ruleName}}'},'notification_template/RULE_FAILURE'],
 ] as const) {
  const wrote=await app.app.inject({method:'PUT',url,headers:{origin,cookie:adminCookie,'x-csrf-token':csrf,'idempotency-key':randomUUID()},payload});
  expect(wrote.statusCode,wrote.body).toBe(200);
  const result=await app.app.inject({url:'/api/audit/'+entity,headers:{cookie:adminCookie}});
  expect(result.statusCode).toBe(200);
  expect(result.json<{events:object[]}>().events).toEqual(expect.arrayContaining([expect.objectContaining({request_id:wrote.headers['x-request-id'],before_after:expect.objectContaining({before:expect.any(Object),after:expect.any(Object)})})]));
  expect((await app.app.inject({url:'/api/audit/'+entity,headers:{cookie:frontCookie}})).statusCode).toBe(403);
 }
 for(const path of ['notification_settings/random','notification_template/SECRET','approval_inbox/not-a-uuid'])expect((await app.app.inject({url:'/api/audit/'+path,headers:{cookie:adminCookie}})).statusCode).toBe(400);
});
