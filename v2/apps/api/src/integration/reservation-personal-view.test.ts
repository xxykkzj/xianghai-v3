import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { CancelReservationSchema, ReservationResponseSchema, ReservationsResponseSchema } from '@hms/contracts';
import { containsKnownIdentityText } from '@hms/domain';
import { teamFixture, teamPayload, staff } from './team-test-fixtures.js';
import { createDevelopmentApplication } from '../dev-application.js';
import { requestHash } from '../security.js';
import { asJson } from '../inventory-common.js';
let f:Awaited<ReturnType<typeof teamFixture>>,noKeys:Awaited<ReturnType<typeof createDevelopmentApplication>>;
beforeAll(async()=>{f=await teamFixture();noKeys=await createDevelopmentApplication({connectionString:inject('databaseUrl'),origin:'http://127.0.0.1:5173',secureCookies:false,developmentKey:'synthetic-personal-view-no-keys-32bytes'});});afterAll(async()=>{await noKeys?.close();await f?.app.close();});
async function legacy(removed=false){
 const number='SYNTHVIEW'+randomUUID().replaceAll('-','').slice(0,10).toUpperCase();
 const made=await f.write('/people',{name:'合成安全客档ABC123',gender:'MALE',phone:null,preferences:[],remarks:'',document:{type:'PASSPORT',number}});expect(made.statusCode,made.body).toBe(201);const personId=made.json<{personId:string}>().personId;
 const reservation=await f.create({...teamPayload(1,'PERSON'),members:[{id:randomUUID(),personId,name:'合成普通姓名ABC123',gender:'MALE',phone:null,document:{action:'CLEAR'}}]});
 const db=f.app.runtime.db;expect((await db.selectFrom('reservation_member').select('document_type_snapshot').where('reservation_id','=',reservation.id).executeTakeFirstOrThrow()).document_type_snapshot).toBeNull();
 await db.updateTable('reservation').set({remarks:'旧备注 '+number.toLowerCase().split('').join(' '),referrer:'旧推荐人 '+number,contact:{name:'旧联系人 '+number,phone:null}}).where('id','=',reservation.id).execute();
 await db.updateTable('reservation_member').set({name_snapshot:'旧名单 '+number,...(removed?{status:'REMOVED' as const}:{})}).where('reservation_id','=',reservation.id).execute();
 if(!await db.selectFrom('team').select('id').where('reservation_id','=',reservation.id).executeTakeFirst())await db.insertInto('team').values({id:randomUUID(),reservation_id:reservation.id,name:'合成历史团队',category_id:'70000000-0000-4000-8000-000000000001',category_name_snapshot:'平台课程'}).execute();
 await db.updateTable('team').set({name:'旧团队 '+number}).where('reservation_id','=',reservation.id).execute();
 const stored=await db.selectFrom('reservation').selectAll().where('id','=',reservation.id).executeTakeFirstOrThrow(),members=await db.selectFrom('reservation_member').selectAll().where('reservation_id','=',reservation.id).execute(),team=await db.selectFrom('team').selectAll().where('reservation_id','=',reservation.id).execute();
 return {number,personId,reservation,stored,members,team};
}
function safe(value:unknown,number:string){expect(containsKnownIdentityText(JSON.stringify(value),[number]),'known document escaped through free text').toBe(false);}
async function unchanged(context:Awaited<ReturnType<typeof legacy>>){expect(await f.app.runtime.db.selectFrom('reservation').selectAll().where('id','=',context.reservation.id).executeTakeFirstOrThrow()).toEqual(context.stored);expect(await f.app.runtime.db.selectFrom('reservation_member').selectAll().where('reservation_id','=',context.reservation.id).execute()).toEqual(context.members);expect(await f.app.runtime.db.selectFrom('team').selectAll().where('reservation_id','=',context.reservation.id).execute()).toEqual(context.team);}
async function privateView(context:Awaited<ReturnType<typeof legacy>>,path:'detail'|'list'){
 if(path==='detail'){
  const response=await f.read(`/reservations/${context.reservation.id}`);
  expect(response.statusCode,response.body).toBe(200);
  expect(response.json<{reservation:{id:string}}>().reservation.id).toBe(context.reservation.id);
  safe(response.json(),context.number);
  return;
 }
 const {count}=await f.app.runtime.db.selectFrom('reservation').select(db=>db.fn.countAll<string>().as('count')).executeTakeFirstOrThrow();
 const pageLimit=Math.ceil(Number(count)/200)+1,seenCursors=new Set<string>(),seenIds=new Set<string>();
 let after:string|null=null,found=false,complete=false;
 for(let page=0;page<pageLimit;page++){
  const response=await f.read('/reservations'+(after?'?after='+encodeURIComponent(after):''));
  expect(response.statusCode,response.body).toBe(200);
  safe(response.json(),context.number);
  const body=ReservationsResponseSchema.parse(response.json());
  for(const row of body.reservations){
   expect(seenIds.has(row.id),'list repeated an order across pages').toBe(false);
   seenIds.add(row.id);
   if(row.id===context.reservation.id)found=true;
  }
  if(body.nextCursor===null){complete=true;break;}
  expect(body.reservations.length,'nonterminal page must contain orders').toBeGreaterThan(0);
  expect(seenCursors.has(body.nextCursor),'list repeated a cursor').toBe(false);
  expect(after===null||body.nextCursor>after,'list cursor must advance').toBe(true);
  seenCursors.add(body.nextCursor);after=body.nextCursor;
 }
 expect(complete,'list must reach its end within the database-derived page bound').toBe(true);
 expect(found,'target order must appear in the paginated list').toBe(true);
}
describe('IDC-04 known-document projection for ordinary reservation views',()=>{
 it.each(['detail','list'] as const)('%s hides a current linked document even when the old snapshot was empty',async path=>{const context=await legacy();await privateView(context,path);await unchanged(context);});
 it.each(['detail','list'] as const)('%s retains privacy context for removed historical members',async path=>{const context=await legacy(true);await privateView(context,path);await unchanged(context);});
 it.each(['receipt','replay'] as const)('old successful reservation %s is safe without modifying its stored original',async route=>{const context=await legacy(),id=context.reservation.id,key=randomUUID(),input=CancelReservationSchema.parse({expectedVersion:1,reason:'合成旧操作理由'}),body=asJson({reservation:{...context.reservation,remarks:'旧备注 '+context.number,referrer:'旧推荐人 '+context.number}});await f.app.runtime.db.insertInto('idempotency').values({actor_id:staff.front,operation:`reservation.cancelled:${id}`,key,request_hash:requestHash({digest:f.app.runtime.personalData!.fingerprintRequest(requestHash(input))}),status_code:200,response:body}).execute();const before=await f.app.runtime.db.selectFrom('idempotency').selectAll().where('actor_id','=',staff.front).where('key','=',key).executeTakeFirstOrThrow();const r=route==='receipt'?await f.read('/reservation-operations/'+key):await f.write(`/reservations/${id}/cancel`,input,f.front,'POST',key);expect(r.statusCode,r.body).toBe(200);safe(r.json(),context.number);expect(await f.app.runtime.db.selectFrom('idempotency').selectAll().where('actor_id','=',staff.front).where('key','=',key).executeTakeFirstOrThrow()).toEqual(before);await unchanged(context);});
 it('a new successful operation on an old order also stores a safe new receipt',async()=>{const context=await legacy(),key=randomUUID(),r=await f.write(`/reservations/${context.reservation.id}/cancel`,{expectedVersion:1,reason:'合成新取消理由'},f.front,'POST',key);expect(r.statusCode,r.body).toBe(200);safe(r.json(),context.number);const receipt=await f.app.runtime.db.selectFrom('idempotency').selectAll().where('actor_id','=',staff.front).where('key','=',key).executeTakeFirstOrThrow();safe(receipt.response,context.number);const stored=await f.app.runtime.db.selectFrom('reservation').selectAll().where('id','=',context.reservation.id).executeTakeFirstOrThrow();expect(stored.remarks).toBe(context.stored.remarks);expect(stored.referrer).toBe(context.stored.referrer);});
 it('missing keys refuses a linked-document read with a safe error',async()=>{const context=await legacy(),r=await noKeys.app.inject({url:`/api/reservations/${context.reservation.id}`,headers:{cookie:f.front.cookie}});expect(r.statusCode,r.body).toBe(503);expect(r.json()).toMatchObject({code:'PERSONAL_DATA_UNAVAILABLE'});safe(r.json(),context.number);await unchanged(context);});
 it('unrelated alphanumeric names and notes retain their literal values',async()=>{const context=await legacy();await f.app.runtime.db.updateTable('reservation').set({remarks:'合成房间ABC123',referrer:'合成推荐XYZ789',contact:{name:'合成联系人ABC123',phone:null}}).where('id','=',context.reservation.id).execute();await f.app.runtime.db.updateTable('reservation_member').set({name_snapshot:'合成姓名ABC123'}).where('reservation_id','=',context.reservation.id).execute();await f.app.runtime.db.updateTable('team').set({name:'合成团队XYZ789'}).where('reservation_id','=',context.reservation.id).execute();const r=await f.read(`/reservations/${context.reservation.id}`);expect(r.statusCode,r.body).toBe(200);const view=ReservationResponseSchema.parse(r.json()).reservation;expect(view).toMatchObject({remarks:'合成房间ABC123',referrer:'合成推荐XYZ789',contact:{name:'合成联系人ABC123'},members:[{name:'合成姓名ABC123'}]});});
});
