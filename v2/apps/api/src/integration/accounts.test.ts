import type { prepareTestDatabase } from '@hms/db/testing';
import { ownedTestDatabase } from './owned-test-database.js';
import { seedSyntheticStaff } from '@hms/uat-data';
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { createDevelopmentApplication } from '../dev-application.js';
import { createApplication } from '../application.js';
import { bootstrapAccount, importUatAccounts } from '../account-provisioning.js';
import { hashUatPassword } from '../uat-password-config.js';
const origin='http://127.0.0.1:5173',password='Synthetic-initial-password-021',newPassword='Synthetic-changed-password-021';
const root='00000000-0000-4000-8000-000000000001';
let app:Awaited<ReturnType<typeof createDevelopmentApplication>>;
let database:Awaited<ReturnType<typeof prepareTestDatabase>>;
type Identity={cookie:string;csrf:string};
type Response=Awaited<ReturnType<typeof app.app.inject>>;
const identity=(r:Response):Identity=>({cookie:r.cookies.map(c=>c.name+'='+c.value).join('; '),csrf:r.json<{csrfToken:string}>().csrfToken});
const post=(url:string,payload:object,actor?:Identity,method:'POST'|'PUT'='POST',key=randomUUID())=>app.app.inject({method,url,payload,headers:{origin,'idempotency-key':key,...(actor?{cookie:actor.cookie,'x-csrf-token':actor.csrf}:{})}});
const read=(url:string,actor:Identity)=>app.app.inject({url,headers:{cookie:actor.cookie}});
const login=(username:string,value=password)=>post('/api/auth/password/login',{username,password:value});
async function admin(){const r=await post('/api/dev/login',{staffId:root});expect(r.statusCode).toBe(201);return identity(r);}
async function create(role:'ADMIN'|'FRONT_DESK'='FRONT_DESK'){
  const username='test-'+randomUUID().slice(0,16);const actor=await admin();
  const r=await post('/api/accounts',{username,password,name:'合成员工',roles:[role]},actor);expect(r.statusCode,r.body).toBe(201);
  const a=await app.runtime.db.selectFrom('employee_account').selectAll().where('username','=',username).executeTakeFirstOrThrow();
  return {username,staffId:a.staff_id,actor};
}
beforeAll(async()=>{database=await ownedTestDatabase('accounts');await seedSyntheticStaff(database.db);app=await createDevelopmentApplication({connectionString:database.connectionString,origin,secureCookies:false,accountsEnabled:true,developmentKey:'synthetic-accounts-test-key-021-only'});});
beforeEach(async()=>{await app.runtime.db.deleteFrom('account_rate').execute();});
afterAll(async()=>{try{await app?.close();}finally{await database?.close();}});
describe('formal account HTTP/PostgreSQL behavior',()=>{
  it('bootstrap refuses a second active password administrator and never overwrites staff',async()=>{
    const input={username:'bootstrap-'+randomUUID().slice(0,12),password,name:'合成首次管理',roles:['ADMIN']};
    await bootstrapAccount(app.runtime.db,input);
    await expect(bootstrapAccount(app.runtime.db,{...input,username:'second-'+randomUUID().slice(0,12)})).rejects.toThrow('ACCOUNT_BOOTSTRAP_ALREADY_COMPLETE');
  });
  it('defaults off in the production application and enforces origin and secret-free secure cookies',async()=>{
    const one=await create();
    const closed=await createApplication({connectionString:database.connectionString,origin:'https://formal.example.test',secureCookies:true});
    const opened=await createApplication({connectionString:database.connectionString,origin:'https://formal.example.test',secureCookies:true,accountsEnabled:true});
    try{
      expect((await closed.app.inject('/api/auth/password/config')).json()).toEqual({configured:false});
      const options={method:'POST' as const,url:'/api/auth/password/login',payload:{username:one.username,password},headers:{origin:'https://formal.example.test','idempotency-key':randomUUID()}};
      expect((await closed.app.inject(options)).statusCode).toBe(503);
      expect((await opened.app.inject({...options,headers:{...options.headers,origin:'https://other.example.test'}})).statusCode).toBe(403);
      const logged=await opened.app.inject(options);expect(logged.statusCode).toBe(201);expect(logged.cookies.every(c=>c.httpOnly&&c.secure&&c.sameSite==='Strict')).toBe(true);
      expect((await opened.app.inject('/api/dev/identities')).statusCode).toBe(404);
    }finally{await closed.close();await opened.close();}
  });
  it('admin creates once with no API reload, conflicts on name, no public registration, and no credential receipt',async()=>{
    const actor=await admin(),username='create-'+randomUUID().slice(0,12),body={username,password,name:'合成测试',roles:['FRONT_DESK']},key=randomUUID();
    const rs=await Promise.all([post('/api/accounts',body,actor,'POST',key),post('/api/accounts',body,actor,'POST',key)]);
    expect(rs.map(r=>r.statusCode)).toEqual([201,201]);
    expect((await login(username)).statusCode).toBe(201);
    expect((await post('/api/accounts',body,actor)).json()).toMatchObject({code:'ACCOUNT_USERNAME_EXISTS'});
    expect((await post('/api/accounts',body)).statusCode).toBe(401);
    const receipt=await app.runtime.db.selectFrom('idempotency').selectAll().where('key','=',key).execute();expect(JSON.stringify(receipt)).not.toContain(password);
    const account=await app.runtime.db.selectFrom('employee_account').selectAll().where('username','=',username).executeTakeFirstOrThrow();expect(account.password_hash).not.toContain(password);expect(account.must_change_password).toBe(true);
  });
  it('first login requires password change and normalized unique nickname; distinct people cannot claim same name',async()=>{
    const one=await create(),two=await create();const a=identity(await login(one.username)),b=identity(await login(two.username));
    expect((await read('/api/account',a)).json()).toMatchObject({profileCompleted:false,mustChangePassword:true});
    expect((await read('/api/reservations',a)).json()).toMatchObject({code:'ACCOUNT_PASSWORD_REQUIRED'});
    const name='合成称呼-'+randomUUID().slice(0,8);
    expect((await post('/api/account/name',{name},a,'PUT')).statusCode).toBe(200);
    expect((await post('/api/account/name',{name:name+'师兄'},b,'PUT')).json()).toMatchObject({code:'NAME_ALREADY_EXISTS'});
    expect((await read('/api/account',a)).json()).toMatchObject({name:name+'师兄',profileCompleted:true});
    const unchanged=await post('/api/account/password',{currentPassword:password,newPassword:password},a,'PUT');
    expect(unchanged.statusCode).toBe(400);
    expect(unchanged.json()).toMatchObject({code:'ACCOUNT_PASSWORD_UNCHANGED'});
    expect((await read('/api/account',a)).json()).toMatchObject({mustChangePassword:true});
    const r=await post('/api/account/password',{currentPassword:password,newPassword},a,'PUT');expect(r.statusCode,r.body).toBe(200);
    expect((await read('/api/session',a)).statusCode).toBe(401);
    const fresh=identity(await login(one.username,newPassword));expect((await read('/api/account',fresh)).json()).toMatchObject({mustChangePassword:false});
    expect((await read('/api/reservations',fresh)).statusCode).toBe(200);
  });
  it('multiple devices coexist, current logout isolates one, password changes revoke web and mini sessions',async()=>{
    const one=await create();await app.runtime.db.updateTable('employee_account').set({must_change_password:false}).where('staff_id','=',one.staffId).execute();
    const first=identity(await login(one.username)),second=identity(await login(one.username));
    expect((await read('/api/account/sessions',first)).json<{sessions:unknown[]}>().sessions).toHaveLength(2);
    expect((await post('/api/logout',{},first)).statusCode).toBe(200);expect((await read('/api/session',second)).statusCode).toBe(200);
    const binding=randomUUID(),mini=randomUUID();await app.runtime.db.insertInto('wechat_binding').values({id:binding,staff_id:one.staffId,openid_hmac:'c'.repeat(64)}).execute();
    await app.runtime.db.insertInto('mini_session').values({id:mini,token_hash:randomUUID().replaceAll('-','').repeat(2),code_hmac:randomUUID().replaceAll('-','').repeat(2),openid_hmac:'c'.repeat(64),binding_id:binding,purpose:'HOUSEKEEPING',expires_at:new Date(Date.now()+3600000)}).execute();
    expect((await post('/api/account/password',{currentPassword:'wrong',newPassword},second,'PUT')).json()).toMatchObject({code:'ACCOUNT_PASSWORD_INVALID'});
    expect((await read('/api/session',second)).statusCode).toBe(200);
    expect((await post('/api/account/password',{currentPassword:password,newPassword},second,'PUT')).statusCode).toBe(200);
    expect((await app.runtime.db.selectFrom('mini_session').select('revoked_at').where('id','=',mini).executeTakeFirstOrThrow()).revoked_at).not.toBeNull();
    expect((await read('/api/session',second)).statusCode).toBe(401);expect((await login(one.username)).statusCode).toBe(401);
  });
  it('disable/re-enable cannot resurrect prior sessions; administrative reset requires first-login change',async()=>{
    const one=await create();const a=identity(await login(one.username));
    expect((await post(`/api/staff/${one.staffId}/access`,{enabled:false,roles:['FRONT_DESK']},one.actor,'PUT')).statusCode).toBe(200);
    expect((await read('/api/session',a)).json()).toMatchObject({code:'STAFF_DISABLED'});
    expect((await read('/api/session',a)).statusCode).toBe(403);
    expect((await login(one.username)).statusCode).toBe(401);
    expect((await post(`/api/staff/${one.staffId}/access`,{enabled:true,roles:['FRONT_DESK']},one.actor,'PUT')).statusCode).toBe(200);
    expect((await read('/api/session',a)).statusCode).toBe(401);
    const current=identity(await login(one.username));
    expect((await post(`/api/accounts/${one.staffId}/password`,{password:newPassword},one.actor,'PUT')).statusCode).toBe(200);
    expect((await read('/api/session',current)).statusCode).toBe(401);
    expect((await read('/api/account',identity(await login(one.username,newPassword)))).json()).toMatchObject({mustChangePassword:true});
  });
  it('logout all revokes all old sessions and a new login works',async()=>{
    const one=await create(),a=identity(await login(one.username)),b=identity(await login(one.username));
    expect((await post('/api/account/logout-all',{},a)).statusCode).toBe(200);expect((await read('/api/session',a)).statusCode).toBe(401);expect((await read('/api/session',b)).statusCode).toBe(401);expect((await login(one.username)).statusCode).toBe(201);
  });
  it('durable concurrent password limits bound unknown names and preserve global quota',async()=>{
    const one=await create();const rs=await Promise.all(Array.from({length:12},()=>login(one.username,'wrong')));expect(rs.filter(r=>r.statusCode===401)).toHaveLength(10);expect(rs.filter(r=>r.statusCode===429)).toHaveLength(2);
    await app.runtime.db.deleteFrom('account_rate').execute();for(let i=0;i<40;i++)await login('unknown-'+i,'wrong');
    const rows=await app.runtime.db.selectFrom('account_rate').selectAll().execute();expect(rows).toHaveLength(2);expect(rows.find(r=>r.bucket==='password:global')?.attempts).toBe(10);
    await sql`UPDATE account_rate SET window_start=clock_timestamp()-interval '16 minutes'`.execute(app.runtime.db);expect((await login(one.username)).statusCode).toBe(201);
  });
  it('imports explicit UAT UUIDs without role changes, closes stale-file passwords, and refuses overwrite',async()=>{
    const id=randomUUID(),credential=await hashUatPassword(password),username='import-'+randomUUID().slice(0,12);
    await app.runtime.db.insertInto('staff').values({id,name:'合成导入-'+id.slice(0,8)+'师兄'}).execute();
    await app.runtime.db.insertInto('staff_role').values({staff_id:id,role:'ADMIN'}).execute();
    const config={version:1 as const,accounts:[{username,staffId:id,salt:credential.salt,hash:credential.hash,expiresAt:new Date(Date.now()+86400000).toISOString()}]};
    const legacy=await createApplication({connectionString:database.connectionString,origin,secureCookies:false,uatPasswords:config});
    try{
      const options={method:'POST' as const,url:'/api/auth/uat-password/login',payload:{username,password},headers:{origin,'idempotency-key':randomUUID()}};
      const before=await legacy.app.inject(options);expect(before.statusCode).toBe(201);
      await importUatAccounts(app.runtime.db,config);
      expect((await legacy.app.inject(options)).json()).toMatchObject({code:'UAT_LOGIN_INVALID'});
      expect((await read('/api/session',identity(before))).statusCode).toBe(401);
      expect((await login(username)).statusCode).toBe(201);
      expect(await app.runtime.db.selectFrom('staff_role').select('role').where('staff_id','=',id).execute()).toEqual([{role:'ADMIN'}]);
      await expect(importUatAccounts(app.runtime.db,config)).rejects.toThrow('ACCOUNT_IMPORT_CONFLICT');
    }finally{await legacy.close();}
  });

});
