import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { createDevelopmentApplication } from '../dev-application.js';
import { AnonymousAuditGate } from '../anonymous-audit.js';
const origin='http://127.0.0.1:5173';
let app:Awaited<ReturnType<typeof createDevelopmentApplication>>,now=0;
beforeAll(async()=>{app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin,secureCookies:false,developmentKey:'synthetic-audit-key-with-32-characters'});app.runtime.anonymousAudit=new AnonymousAuditGate({now:()=>now});});
afterAll(async()=>{await app?.close();});
it('M0-N2 IAM-04: real HTTP anonymous flood has bounded writes and aggregate counts with no spoofed identity',async()=>{
 const replies=await Promise.all(Array.from({length:200},(_,i)=>app.app.inject({url:'/api/staff',headers:{'x-role':'ADMIN','x-user-id':randomUUID(),cookie:'hms_session=invalid'+i+'; hms_csrf=invalid'}})));
 expect(replies.every(r=>r.statusCode===401)).toBe(true);
 const requestIds=replies.map(r=>r.headers['x-request-id'] as string);
 const records=await app.runtime.db.selectFrom('audit_event').selectAll().where('request_id','in',requestIds).execute();
 expect(records).toHaveLength(20);expect(records.every(r=>r.actor_id===null&&r.action==='access.denied')).toBe(true);
 now=60000;const last=await app.app.inject('/api/staff');
 const summary=await app.runtime.db.selectFrom('audit_event').selectAll().where('request_id','=',last.headers['x-request-id'] as string).where('action','=','access.denied.suppressed').executeTakeFirstOrThrow();
 expect(summary.before_after).toEqual({unauthorized:180,forbidden:0,windowMs:60000});
});
it('M0-N2 IAM-04: known staff denials remain individually attributable after the anonymous budget is exhausted',async()=>{
 const signed=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId:'00000000-0000-4000-8000-000000000003'}});
 expect(signed.statusCode,signed.body).toBe(201);const cookie=signed.cookies.map(c=>c.name+'='+c.value).join('; ');
 const replies=await Promise.all(Array.from({length:40},()=>app.app.inject({url:'/api/staff',headers:{cookie}})));
 expect(replies.every(r=>r.statusCode===403)).toBe(true);
 const records=await app.runtime.db.selectFrom('audit_event').selectAll().where('request_id','in',replies.map(r=>r.headers['x-request-id'] as string)).execute();
 expect(records).toHaveLength(40);expect(records.every(r=>r.actor_id==='00000000-0000-4000-8000-000000000003')).toBe(true);
 const crossOrigin=await app.app.inject({method:'POST',url:'/api/logout',headers:{origin:'https://untrusted.invalid',authorization:'Bearer invalid',cookie,'idempotency-key':randomUUID()},payload:{}});
 expect(crossOrigin.statusCode).toBe(403);
 expect(await app.runtime.db.selectFrom('audit_event').select('actor_id').where('request_id','=',crossOrigin.headers['x-request-id'] as string).executeTakeFirstOrThrow()).toEqual({actor_id:'00000000-0000-4000-8000-000000000003'});
});
