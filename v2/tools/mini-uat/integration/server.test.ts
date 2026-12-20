import { syntheticLabel } from '../../../test/fixtures/synthetic-label.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { MiniLoginResponseSchema, SessionResponseSchema, WechatInvitationResponseSchema, StayOperationResponseSchema, TaskResponseSchema } from '@hms/contracts';
import { createApplication } from '../../../apps/api/src/application.js';
import { createMiniUatServer } from '../server.js';
const key=randomBytes(32).toString('hex'), logs:Record<string,unknown>[]=[];
let app:Awaited<ReturnType<typeof createMiniUatServer>>;
const options=()=>({connectionString:inject('databaseUrl'),databasePurpose:'TEST' as const,markerToken:'synthetic-unused-test-marker',mode:'synthetic-mini-uat',host:'127.0.0.1',port:0,uatKey:key,developmentKey:randomBytes(32).toString('hex'),wechatHmacKey:randomBytes(32).toString('hex'),logSink:(entry:Record<string,unknown>)=>logs.push(entry)});
beforeAll(async()=>{app=await createMiniUatServer(options());});
afterAll(async()=>{await app?.close();});
async function code(installationId:string=randomUUID(),accessKey:string|null=key){return fetch(app.baseUrl+'/api/mini-uat/code',{method:'POST',headers:{'content-type':'application/json',...(accessKey?{'x-hms-mini-uat-key':accessKey}:{})},body:JSON.stringify({installationId})});}
it('HK-02 IAM-05 C3 code issuance requires the distinct UAT key and rejects client-selected identity',async()=>{
 expect((await code(undefined,null)).status).toBe(403);
 expect((await code(undefined,'wrong-key')).status).toBe(403);
 expect((await code('not-a-uuid')).status).toBe(400);
 const response=await fetch(app.baseUrl+'/api/mini-uat/code',{method:'POST',headers:{'content-type':'application/json','x-hms-mini-uat-key':key},body:JSON.stringify({installationId:randomUUID(),staffId:randomUUID()})});expect(response.status).toBe(400);
});
it('HK-02 IAM-05 C3 normal production application never registers the synthetic code route',async()=>{
 const production=await createApplication({connectionString:inject('databaseUrl'),origin:'https://synthetic-production.invalid',secureCookies:true,outboxQueue:`hms.no.uat.${randomUUID()}`});
 try{expect((await production.app.inject({method:'POST',url:'/api/mini-uat/code',payload:{installationId:randomUUID()}})).statusCode).toBe(404);}finally{await production.close();}
});
it('HK-02 IAM-03 C3 real HTTP code is one-use, stable per installation and never persists raw credentials',async()=>{
 const installation=randomUUID(),issued=await code(installation);expect(issued.status).toBe(200);const issuedBody=await issued.json() as {code:string};
 const login=()=>fetch(app.baseUrl+'/api/mini/auth/login',{method:'POST',headers:{'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify({code:issuedBody.code})});
 const fresh=await login();expect(fresh.status).toBe(201);const credential=MiniLoginResponseSchema.parse(await fresh.json());expect(credential.state).toBe('UNBOUND');expect((await login()).status).toBe(401);
 const second=await code(installation);expect(second.status).toBe(200);expect((await second.json() as {code:string}).code).not.toBe(issuedBody.code);
 expect(JSON.stringify(logs)).not.toContain(issuedBody.code);expect(JSON.stringify(logs)).not.toContain(key);
 const attempts=await app.application.runtime.db.selectFrom('mini_auth_attempt').selectAll().execute();expect(JSON.stringify(attempts)).not.toContain(issuedBody.code);
});
it('HK-01 HK-02 HK-03 HK-04 IAM-03 C3 issued code follows real invitation, checkout, cleaning completion and revocation',async()=>{
 const origin='http://127.0.0.1:5175',logged=await fetch(app.baseUrl+'/api/dev/login',{method:'POST',headers:{origin,'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify({staffId:'00000000-0000-4000-8000-000000000001'})});expect(logged.status).toBe(201);
 const cookie=logged.headers.getSetCookie().map(c=>c.split(';')[0]).join('; '),csrf=SessionResponseSchema.parse(await logged.json()).csrfToken;
 const web=async(path:string,payload:object)=>{const response=await fetch(app.baseUrl+'/api'+path,{method:'POST',headers:{origin,cookie,'x-csrf-token':csrf,'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify(payload)});expect(response.ok).toBe(true);return response.json() as Promise<unknown>;};
 const cleaner=randomUUID();await app.application.runtime.db.transaction().execute(async db=>{await db.insertInto('staff').values({id:cleaner,name:'合成真机保洁'}).execute();await db.insertInto('staff_role').values({staff_id:cleaner,role:'HOUSEKEEPING'}).execute();});
 const invitation=WechatInvitationResponseSchema.parse(await web('/wechat/invitations',{staffId:cleaner}));const issued=await code();expect(issued.status).toBe(200);
 const login=await fetch(app.baseUrl+'/api/mini/auth/login',{method:'POST',headers:{'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify(await issued.json())});expect(login.status).toBe(201);const identity=MiniLoginResponseSchema.parse(await login.json());if(identity.state==='REAUTHENTICATE')throw new Error('SYNTHETIC_CREDENTIAL_REQUIRED');
 const mini=async(path:string,payload?:object,idempotency=randomUUID())=>fetch(app.baseUrl+'/api/mini'+path,{method:payload?'POST':'GET',headers:{authorization:`Bearer ${identity.token}`,'content-type':'application/json','idempotency-key':idempotency},...(payload?{body:JSON.stringify(payload)}:{})});
 expect((await mini('/binding',{invitationCode:invitation.code})).status).toBe(200);
 const day=(n:number)=>new Date(Date.now()+8*3600000+n*86400000).toISOString().slice(0,10),building=randomUUID(),floor=randomUUID(),type=randomUUID(),room=randomUUID(),bed=randomUUID(),reservation=randomUUID(),stay=randomUUID(),during=`[${day(0)},${day(2)})`;
 await app.application.runtime.db.transaction().execute(async db=>{await db.insertInto('building').values({id:building,name:syntheticLabel(building),key_mode:'NONE'}).execute();await db.insertInto('floor').values({id:floor,building_id:building,name:'合成真机层'}).execute();await db.insertInto('room_type').values({id:type,name:syntheticLabel(type),default_bed_count:1,gender_policy:'ANY'}).execute();await db.insertInto('room').values({id:room,building_id:building,floor_id:floor,room_type_id:type,number:'合成真机房',kind:'GUEST'}).execute();await db.insertInto('bed').values({id:bed,room_id:room,label:'合成床'}).execute();await db.insertInto('reservation').values({id:reservation,reference:`合成UAT-${reservation}`,source:'FRONT_DESK',mode:'ROOM_BLOCK',during}).execute();await db.insertInto('room_stay').values({id:stay,reservation_id:reservation,room_id:room,during,exclusive:true,gender_key:'MALE',status:'IN_HOUSE',actual_check_in_at:new Date(Date.now()-1000)}).execute();await db.insertInto('bed_hold').values({id:randomUUID(),room_stay_id:stay,room_id:room,bed_id:bed,during,active:true}).execute();});
 const departed=StayOperationResponseSchema.parse(await web(`/reservations/${reservation}/stays/check-out`,{expectedVersion:1,selections:[{scope:'ROOM',stayId:stay,expectedStayVersion:1,returnCardIds:[],capacityDisposition:'RELEASE'}],occurrence:{kind:'NOW'}}));const task=departed.cleaningTasks[0]!;
 const listed=await mini(`/tasks?floorId=${floor}`);expect(listed.status).toBe(200);const text=await listed.text();expect(text).toContain(task.id);for(const forbidden of ['reservationId','phone','document','occupant','lockCode'])expect(text).not.toContain(`"${forbidden}"`);
 const detail=TaskResponseSchema.parse(await (await mini(`/tasks/${task.id}`)).json());
 const operation=randomUUID(),payload={expectedVersion:detail.task.version,confirmed:true};const completed=await mini(`/tasks/${task.id}/complete`,payload,operation);expect(completed.status).toBe(200);const result=TaskResponseSchema.parse(await completed.json());expect(result.roomState.baseState).toBe('AVAILABLE');expect((await mini(`/tasks/${task.id}/complete`,payload,operation)).status).toBe(200);
 const binding=await app.application.runtime.db.selectFrom('wechat_binding').selectAll().where('staff_id','=',cleaner).executeTakeFirstOrThrow();await web(`/wechat/bindings/${binding.id}/revoke`,{expectedVersion:binding.version,confirmed:true});expect((await mini('/session')).status).toBe(401);
});

it('HK-02 IAM-05 C3 real raw HTTP rejects encoded and dot routes before any application dispatch',async()=>{
 for(const path of ['/api/mini/../dev/login','/api/mini/%2e%2e/dev/login','/api/%6dini/tasks','/api/mini%2f../dev/login','//api/mini/tasks','http://127.0.0.1/api/mini/tasks']){
  const status=await new Promise<number>((resolve,reject)=>{const request=httpRequest(app.baseUrl,{path,method:'GET',headers:{origin:'http://127.0.0.1:5175','x-forwarded-for':'127.0.0.1'}},response=>{response.resume();resolve(response.statusCode??0);});request.on('error',reject);request.end();});expect(status).toBe(400);
 }
 const oversized=await fetch(app.baseUrl+'/api/mini-uat/code',{method:'POST',headers:{'content-type':'application/json','x-hms-mini-uat-key':key},body:JSON.stringify({installationId:randomUUID(),padding:'x'.repeat(1100)})});expect(oversized.status).toBe(413);
});
it('HK-02 IAM-05 C3 server factory refuses mismatched purpose and an external database before connecting',async()=>{
 await expect(createMiniUatServer({...options(),databasePurpose:'UAT',port:4325})).rejects.toThrow('DATABASE_TARGET_REJECTED');
 await expect(createMiniUatServer({...options(),connectionString:'postgresql://synthetic:synthetic@192.168.22.1/hms_test_unknown'})).rejects.toThrow('MINI_UAT_DATABASE_REJECTED');
});
