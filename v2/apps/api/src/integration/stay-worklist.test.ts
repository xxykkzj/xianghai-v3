import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { sql } from 'kysely';
import { businessDateAt } from '@hms/domain';
import { StayWorklistResponseSchema } from '@hms/contracts';
import { asJson } from '../inventory-common.js';
import { checkInStays, checkOutStays } from '../stay-operations.js';
import { stayWorklist } from '../stay-worklist.js';
import { StayWorklistQuerySchema } from '@hms/contracts';
import { createDevelopmentApplication } from '../dev-application.js';
import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { createDatabase, validateEnvironment } from '@hms/db';
import { prepareTestDatabase } from '@hms/db/testing';
import { seedSyntheticStaff } from '@hms/uat-data';
import { actor, command as sharedCommand, fixture as sharedFixture, reasonServices } from './stay-test-fixtures.js';
const day=(offset=0)=>businessDateAt(new Date(Date.now()+offset*86_400_000));
let app:Awaited<ReturnType<typeof createDevelopmentApplication>>,cookie:string;
let admin:ReturnType<typeof createDatabase>,handle:Awaited<ReturnType<typeof prepareTestDatabase>>,ownedName:string|undefined;
let parentCounts:Record<string,string>|undefined;
const command:typeof sharedCommand=perform=>sharedCommand(perform,handle);
const fixture:typeof sharedFixture=(exclusive,mode,keyMode,planned)=>sharedFixture(exclusive,mode,keyMode,planned,handle);
async function readParentCounts(){
 const result=await admin.pool.query<Record<string,string>>(`SELECT
  (SELECT count(*) FROM building)::text AS buildings,(SELECT count(*) FROM floor)::text AS floors,
  (SELECT count(*) FROM room_type)::text AS types,(SELECT count(*) FROM room)::text AS rooms,
  (SELECT count(*) FROM reservation)::text AS reservations,(SELECT count(*) FROM room_stay)::text AS stays,
  (SELECT count(*) FROM room_stay_occupant)::text AS occupants,(SELECT count(*) FROM bed_hold)::text AS holds`);
 return result.rows[0]!;
}
beforeAll(async()=>{
 const parentUrl=inject('databaseUrl');admin=createDatabase(parentUrl);
 await validateEnvironment(admin.pool,parentUrl,'test');
 parentCounts=await readParentCounts();
 const name=`hms_test_worklist_${randomUUID().replaceAll('-','')}`,url=new URL(parentUrl);url.pathname=`/${name}`;
 await admin.pool.query(`CREATE DATABASE "${name}"`);ownedName=name;
 handle=await prepareTestDatabase({connectionString:url.href});await seedSyntheticStaff(handle.db);
 app=await createDevelopmentApplication({connectionString:handle.connectionString,personalData:integrationPersonalDataConfig(),origin:'http://127.0.0.1:5173',secureCookies:false,developmentKey:'synthetic-worklist-http-session-key-long'});
 const login=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin:'http://127.0.0.1:5173','idempotency-key':randomUUID()},payload:{staffId:actor}});
 expect(login.statusCode).toBe(201);cookie=login.cookies.map(c=>`${c.name}=${c.value}`).join('; ');
});
afterAll(async()=>{
 try{await app?.close();}
 finally{
  try{await handle?.close();}
  finally{
   try{
    if(ownedName){
     const name=ownedName;await admin.pool.query(`DROP DATABASE "${name}"`);ownedName=undefined;
     expect((await admin.pool.query<{present:boolean}>('SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname=$1) AS present',[name])).rows[0]?.present).toBe(false);
    }
    if(parentCounts)expect(await readParentCounts(),'worklist fixtures must not change the shared suite database').toEqual(parentCounts);
   }finally{await admin?.destroy();}
  }
 }
});
async function overdue(){const f=await fixture(false,'PERSON','NONE',`[${day(-3)},${day(-1)})`);await command(async db=>{await db.updateTable('room_stay').set({status:'IN_HOUSE',actual_check_in_at:new Date(`${day(-3)}T03:00:00Z`)}).where('id','=',f.stay).execute();await db.updateTable('room_stay_occupant').set({actual_check_in_at:new Date(`${day(-3)}T03:00:00Z`)}).where('room_stay_id','=',f.stay).execute();});return f;}
type Worklist=ReturnType<typeof StayWorklistResponseSchema.parse>;
async function readAll(kind:string,limit=100){
 const count=await handle.db.selectFrom('room_stay_occupant').select(eb=>eb.fn.countAll<string>().as('count')).executeTakeFirstOrThrow();const stays=await handle.db.selectFrom('room_stay').select(eb=>eb.fn.countAll<string>().as('count')).executeTakeFirstOrThrow();
 const bound=Math.ceil((Number(count.count)*4+Number(stays.count)*5)/limit)+1,items:Worklist['items']=[],seen=new Set<string>();let after:string|null=null;
 for(let page=0;page<bound;page++){const response=await app.app.inject({url:`/api/stay-worklist?${kind?"kind="+kind+"&":""}limit=${limit}${after?'&after='+after:''}`,headers:{cookie}});expect(response.statusCode,response.body).toBe(200);const body=StayWorklistResponseSchema.parse(response.json());expect(body.items.length).toBeLessThanOrEqual(limit);for(const item of body.items){const key=`${item.stayId}:${item.kind}:${item.person?.occupantId??'room'}`;expect(seen.has(key)).toBe(false);seen.add(key);items.push(item);}if(!body.nextCursor)return items;expect(body.nextCursor).not.toBe(after);after=body.nextCursor;}
 throw new Error('WORKLIST_CURSOR_DID_NOT_FINISH');
}
async function readAt(kind:string,at:Date,limit=100){
 const items:Worklist['items']=[],seen=new Set<string>();let after:string|undefined;const count=await handle.db.selectFrom('room_stay_occupant').select(eb=>eb.fn.countAll<string>().as('count')).executeTakeFirstOrThrow(),stays=await handle.db.selectFrom('room_stay').select(eb=>eb.fn.countAll<string>().as('count')).executeTakeFirstOrThrow();
 const bound=Math.ceil((Number(count.count)*4+Number(stays.count)*5)/limit)+1;
 for(let page=0;page<bound;page++){const body=await stayWorklist(app.runtime,StayWorklistQuerySchema.parse({limit,...(kind?{kind}:{}),...(after?{after}:{})}),at);for(const item of body.items){const key=`${item.stayId}:${item.kind}:${item.person?.occupantId??'room'}`;expect(seen.has(key)).toBe(false);seen.add(key);items.push(item);}if(!body.nextCursor)return items;after=body.nextCursor;}throw new Error('WORKLIST_AT_CURSOR_DID_NOT_FINISH');
}
describe('STAY-08 complete bounded front desk worklist',()=>{
 it('STAY-08 at least 2000 valid future stays cannot hide people still in house after their planned departure',async()=>{
  const f=await overdue(),building=randomUUID(),floor=randomUUID(),type=randomUUID(),reservation=randomUUID();
  const unrelatedStay=await handle.db.selectFrom('room_stay').selectAll().where('id','=',f.stay).executeTakeFirstOrThrow();
  await handle.db.transaction().execute(async db=>{
   await db.insertInto('building').values({id:building,name:'合成待办规模楼',key_mode:'NONE'}).execute();await db.insertInto('floor').values({id:floor,building_id:building,name:'合成规模层'}).execute();await db.insertInto('room_type').values({id:type,name:'合成待办单床型',default_bed_count:1,gender_policy:'ANY'}).execute();
   await db.insertInto('reservation').values({id:reservation,reference:reservation,source:'FRONT_DESK',mode:'ROOM_BLOCK',during:'[2099-01-01,2099-01-02)',created_by:actor}).execute();
   await sql`create temporary table worklist_future_fixture on commit drop as select i,gen_random_uuid() room,gen_random_uuid() bed,('00000000-1111-4111-8111-'||lpad(i::text,12,'0'))::uuid stay from generate_series(1,2000) i`.execute(db);
   await sql`insert into room(id,building_id,floor_id,room_type_id,number,kind) select room,${building}::uuid,${floor}::uuid,${type}::uuid,'合成未来房'||i,'GUEST' from worklist_future_fixture`.execute(db);
   await sql`insert into bed(id,room_id,label) select bed,room,'合成床' from worklist_future_fixture`.execute(db);
   await sql`insert into room_stay(id,reservation_id,room_id,during,exclusive,gender_key) select stay,${reservation}::uuid,room,'[2099-01-01,2099-01-02)'::daterange,true,'MALE' from worklist_future_fixture`.execute(db);
   await sql`insert into bed_hold(id,room_stay_id,room_id,bed_id,during,active) select gen_random_uuid(),stay,room,bed,'[2099-01-01,2099-01-02)'::daterange,true from worklist_future_fixture`.execute(db);
   await sql`set constraints all immediate`.execute(db);
  });
  const preceding=await handle.db.selectFrom('room_stay').select(eb=>eb.fn.countAll<string>().as('count')).where('active','=',true).where('id','<',f.stay).executeTakeFirstOrThrow();expect(Number(preceding.count)).toBeGreaterThanOrEqual(2000);
  const items=await readAll('OVERDUE');expect(items.filter(item=>item.stayId===f.stay).flatMap(item=>item.occupantIds).sort()).toEqual(f.occupants.map(o=>o.id).sort());
  expect(await handle.db.selectFrom('room_stay').selectAll().where('id','=',f.stay).executeTakeFirstOrThrow()).toEqual(unrelatedStay);
 },120_000);

 it('STAY-08 stable small pages list each actual person by historical name without duplicates or writes',async()=>{
  const f=await overdue(),before=await handle.db.selectFrom('room_stay_occupant').selectAll().where('room_stay_id','=',f.stay).orderBy('id').execute();
  const items=(await readAll('OVERDUE',1)).filter(item=>item.stayId===f.stay);expect(items).toHaveLength(2);expect(items.map(item=>item.person?.name).sort()).toEqual(['合成操作客0','合成操作客1']);expect(items.map(item=>item.person?.occupantId).sort()).toEqual(f.occupants.map(o=>o.id).sort());expect(await handle.db.selectFrom('room_stay_occupant').selectAll().where('room_stay_id','=',f.stay).orderBy('id').execute()).toEqual(before);
 });
 it('STAY-08 partial arrival, unknown room, disabled no-show and multiple unreturned cards retain distinct meanings',async()=>{
  const f=await fixture(false,'PERSON','NONE',`[${day(-3)},${day(-1)})`),room=await fixture(true,'ROOM_BLOCK','NONE',`[${day(-3)},${day(-1)})`),settings=await handle.db.selectFrom('stay_settings').selectAll().executeTakeFirstOrThrow();
  await command(async db=>{for(const id of [f.stay,room.stay])await db.updateTable('room_stay').set({status:'IN_HOUSE',actual_check_in_at:new Date(`${day(-3)}T03:00:00Z`)}).where('id','=',id).execute();await db.updateTable('room_stay_occupant').set({actual_check_in_at:new Date(`${day(-3)}T03:00:00Z`)}).where('id','=',f.occupants[0]!.id).execute();});
  for(let i=0;i<2;i++)await handle.db.insertInto('key_card').values({id:randomUUID(),room_stay_id:f.stay,room_id:f.room,source:'MANUAL',issue_kind:i?'COPY':'NEW',valid:`[${day(-3)}T00:00:00Z,${day(1)}T00:00:00Z)`}).execute();
  try{
   await handle.db.updateTable('stay_settings').set({no_show_enabled:true,no_show_local_time:'00:00',overdue_auto_checkout_enabled:false}).execute();
   const overdueItems=await readAll('OVERDUE');expect(overdueItems.filter(i=>i.stayId===f.stay).flatMap(i=>i.occupantIds)).toEqual([f.occupants[0]!.id]);expect(overdueItems.find(i=>i.stayId===room.stay)).toMatchObject({mode:'ROOM_BLOCK',person:null,occupantIds:[]});expect((await readAll('NO_SHOW_BLOCKED')).filter(i=>i.stayId===f.stay).flatMap(i=>i.occupantIds)).toEqual([f.occupants[1]!.id]);
   await handle.db.updateTable('stay_settings').set({no_show_enabled:false,overdue_auto_checkout_enabled:true}).execute();expect((await readAll('NO_SHOW_BLOCKED')).filter(i=>i.stayId===f.stay)).toEqual([]);expect((await readAll('OVERDUE')).filter(i=>i.stayId===f.stay)).toHaveLength(1);
  }finally{await handle.db.updateTable('stay_settings').set({no_show_enabled:settings.no_show_enabled,no_show_local_time:settings.no_show_local_time,overdue_auto_checkout_enabled:settings.overdue_auto_checkout_enabled}).execute();}
 });
 it('STAY-07 STAY-08 no-show cutoff matches Beijing time and all-kind pages do not repeat a person within one kind',async()=>{
  const f=await fixture(),settings=await handle.db.selectFrom('stay_settings').selectAll().executeTakeFirstOrThrow();await handle.db.insertInto('key_card').values({id:randomUUID(),room_stay_id:f.stay,room_id:f.room,source:'MANUAL',issue_kind:'NEW',valid:'[2099-06-01T00:00:00Z,2099-06-04T00:00:00Z)'}).execute();
  try{await handle.db.updateTable('stay_settings').set({no_show_enabled:true,no_show_local_time:'22:00'}).execute();expect((await readAt('NO_SHOW_BLOCKED',new Date('2099-06-01T13:59:59Z'))).filter(i=>i.stayId===f.stay)).toEqual([]);expect((await readAt('NO_SHOW_BLOCKED',new Date('2099-06-01T14:00:00Z'))).filter(i=>i.stayId===f.stay)).toHaveLength(2);const all=(await readAt('',new Date('2099-06-01T14:00:00Z'),1)).filter(i=>i.stayId===f.stay);expect(all.map(i=>i.kind).sort()).toEqual(['ARRIVAL','ARRIVAL','NO_SHOW_BLOCKED','NO_SHOW_BLOCKED']);expect(new Set(all.map(i=>`${i.kind}:${i.person?.occupantId}`)).size).toBe(4);}finally{await handle.db.updateTable('stay_settings').set({no_show_enabled:settings.no_show_enabled,no_show_local_time:settings.no_show_local_time}).execute();}
 });
 it('STAY-08 empty ended stays still expose one pending-card work item and no phantom people',async()=>{
  const f=await fixture(true,'ROOM_BLOCK','NONE',`[${day()},${day(1)})`),at=new Date();
  await command(db=>checkInStays(db,f.id,actor,{expectedVersion:1,selections:[{scope:'ROOM',stayId:f.stay,expectedStayVersion:1}],occurrence:{kind:'NOW'}},at));
  for(let i=0;i<2;i++)await handle.db.insertInto('key_card').values({id:randomUUID(),room_stay_id:f.stay,room_id:f.room,source:'MANUAL',issue_kind:i?'COPY':'NEW',valid:`[${day()}T00:00:00Z,${day(1)}T00:00:00Z)`}).execute();
  const reservation=await handle.db.selectFrom('reservation').select('version').where('id','=',f.id).executeTakeFirstOrThrow(),stay=await handle.db.selectFrom('room_stay').select('version').where('id','=',f.stay).executeTakeFirstOrThrow();
  await command(db=>checkOutStays(db,f.id,actor,{expectedVersion:reservation.version,selections:[{scope:'ROOM',stayId:f.stay,expectedStayVersion:stay.version,capacityDisposition:'RELEASE',returnCardIds:[]}],occurrence:{kind:'NOW'}},new Date(at.getTime()+1000)));
  expect((await handle.db.selectFrom('room_stay').select('during').where('id','=',f.stay).executeTakeFirstOrThrow()).during).toBe('empty');const items=(await readAll('PENDING_RETURN')).filter(i=>i.stayId===f.stay);expect(items).toHaveLength(1);expect(items[0]).toMatchObject({person:null,occupantIds:[],during:{from:day(),to:day()}});expect((await readAll('OVERDUE')).filter(i=>i.stayId===f.stay)).toEqual([]);
 });
 it('STAY-08 IDC-04 names use current linked identity protection and fail closed when keys are absent',async()=>{
  const f=await overdue(),person=f.occupants[0]!.person,number='SYNTHWORKLISTPASSPORT';await handle.db.insertInto('person_identity').values({person_id:person,doc_type:'PASSPORT',number_encrypted:asJson(reasonServices!.identity.encrypt(number,{personId:person,documentType:'PASSPORT'})),number_hmac:reasonServices!.identity.fingerprint('PASSPORT',number),masked:'SYN***ORT'}).execute();await handle.db.updateTable('reservation_member').set({name_snapshot:`历史姓名 ${number}`}).where('id','=',f.occupants[1]!.member).execute();
  const items=(await readAll('OVERDUE')).filter(i=>i.stayId===f.stay);expect(items.find(i=>i.person?.occupantId===f.occupants[1]!.id)?.person?.name).toBe('该字段含证件信息，已隐藏。');expect(JSON.stringify(items)).not.toContain(number);expect((await handle.db.selectFrom('reservation_member').select('name_snapshot').where('id','=',f.occupants[1]!.member).executeTakeFirstOrThrow()).name_snapshot).toContain(number);
  const old=app.runtime.personalData;try{app.runtime.personalData=undefined;const result=await app.app.inject({url:'/api/stay-worklist?kind=OVERDUE',headers:{cookie}});expect(result.statusCode).toBe(503);expect(result.body).not.toContain(number);}finally{app.runtime.personalData=old;}
 });
 it('STAY-08 departure today becomes overdue tomorrow; future and retained capacity never invent arrivals',async()=>{
  const due=await fixture(false,'PERSON','NONE',`[${day(-3)},${day()})`),future=await fixture(false,'PERSON','NONE',`[${day(1)},${day(2)})`),retained=await fixture(true,'PERSON','NONE',`[${day()},${day(1)})`),at=new Date();
  await command(async db=>{await db.updateTable('room_stay').set({status:'IN_HOUSE',actual_check_in_at:new Date(`${day(-3)}T03:00:00Z`)}).where('id','=',due.stay).execute();await db.updateTable('room_stay_occupant').set({actual_check_in_at:new Date(`${day(-3)}T03:00:00Z`)}).where('room_stay_id','=',due.stay).execute();});
  await command(db=>checkInStays(db,retained.id,actor,{expectedVersion:1,selections:[{scope:'ROOM',stayId:retained.stay,expectedStayVersion:1}],occurrence:{kind:'NOW'}},at));const r=await handle.db.selectFrom('reservation').select('version').where('id','=',retained.id).executeTakeFirstOrThrow(),s=await handle.db.selectFrom('room_stay').select('version').where('id','=',retained.stay).executeTakeFirstOrThrow();
  await command(db=>checkOutStays(db,retained.id,actor,{expectedVersion:r.version,selections:[{scope:'PEOPLE',stayId:retained.stay,expectedStayVersion:s.version,occupantIds:retained.occupants.map(o=>o.id),capacityDisposition:'KEEP',returnCardIds:[]}],occurrence:{kind:'NOW'}},new Date(at.getTime()+1000)));
  expect((await handle.db.selectFrom('room_stay').select('capacity_retained').where('id','=',retained.stay).executeTakeFirstOrThrow()).capacity_retained).toBe(true);
  expect((await readAll('DEPARTURE')).filter(i=>i.stayId===due.stay)).toHaveLength(2);expect((await readAll('OVERDUE')).filter(i=>i.stayId===due.stay)).toEqual([]);expect((await readAt('OVERDUE',new Date(at.getTime()+86_400_000))).filter(i=>i.stayId===due.stay)).toHaveLength(2);
  expect((await readAll('ARRIVAL')).filter(i=>(i.stayId===future.stay||i.stayId===retained.stay))).toEqual([]);expect((await readAll('',2)).filter(i=>i.stayId===retained.stay)).toEqual([]);
 });
 it('STAY-08 rejects invalid cursor and mismatched filter, page size, day or rule version',async()=>{
  await overdue();const first=await app.app.inject({url:'/api/stay-worklist?kind=OVERDUE&limit=1',headers:{cookie}}),body=StayWorklistResponseSchema.parse(first.json());expect(body.nextCursor).not.toBeNull();const after=body.nextCursor!;
  for(const query of ['limit=101','kind=BAD','after=YWJj',`kind=ARRIVAL&limit=1&after=${after}`,`kind=OVERDUE&limit=2&after=${after}`]){const response=await app.app.inject({url:'/api/stay-worklist?'+query,headers:{cookie}});expect(response.statusCode).toBe(400);expect(response.json()).toMatchObject({code:'VALIDATION_ERROR'});}
  const decoded=JSON.parse(Buffer.from(after,'base64url').toString()) as Record<string,unknown>;for(const change of [{settings:999999},{at:`${day(-1)}T00:00:00.000Z`}]){const stale=Buffer.from(JSON.stringify({...decoded,...change})).toString('base64url');const response=await app.app.inject({url:`/api/stay-worklist?kind=OVERDUE&limit=1&after=${stale}`,headers:{cookie}});expect(response.statusCode).toBe(409);expect(response.json()).toMatchObject({code:'STALE_VERSION'});}
 });
});
