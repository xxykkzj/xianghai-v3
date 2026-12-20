import { PersonSchema, PersonResponseSchema, PeopleResponseSchema, PersonVisitsResponseSchema, type PeopleSearch, type Person } from '@hms/contracts';
import { normalizeIdentityDocument, IdentityValidationError } from '@hms/domain';
import type { FastifyRequest } from 'fastify';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { asJson } from './inventory-common.js';
import { dateInterval, requirePersonalData } from './reservation-common.js';
import { authorizePeople, peopleAudit, type PeopleTransaction } from './people-common.js';
function queryPeople(db:PeopleTransaction){return db.selectFrom('person as p').leftJoin('person_identity as i','i.person_id','p.id').selectAll('p').select(['i.doc_type','i.masked']);}
type Row=Awaited<ReturnType<ReturnType<typeof queryPeople>['execute']>>[number];
export function personDto(row:Row):Person{return PersonSchema.parse({id:row.id,name:row.name,gender:row.gender,phone:row.phone,preferences:row.preferences,remarks:row.remarks,version:row.version,archivedAt:row.archived_at?.toISOString()??null,createdAt:row.created_at.toISOString(),updatedAt:row.updated_at.toISOString(),document:row.doc_type&&row.masked?{protected:true,type:row.doc_type,masked:row.masked}:{protected:false,type:null,masked:null}});}
export async function personView(db:PeopleTransaction,id:string){
 const row=await queryPeople(db).where('p.id','=',id).executeTakeFirst();if(!row)throw new ApiFailure(404,'NOT_FOUND');
 const others=await queryPeople(db).where('p.id','!=',id).where('p.archived_at','is',null).where(eb=>eb.or([eb('p.name','=',row.name),...(row.phone?[eb('p.phone','=',row.phone)]:[])])).orderBy('p.id').limit(20).execute();
 return PersonResponseSchema.parse({person:personDto(row),possibleDuplicates:others.map(p=>{const d=personDto(p);return {id:d.id,name:d.name,phone:d.phone,document:d.document};})});
}
export async function readPerson(runtime:Runtime,request:FastifyRequest,id:string){
 return runtime.db.transaction().execute(async db=>{const actor=await authorizePeople(db,request,'people.read');const result=await personView(db,id);await peopleAudit(runtime,db,request,actor.id,'people.viewed',id,{version:result.person.version});return result;});
}
export async function searchPeople(runtime:Runtime,request:FastifyRequest,input:PeopleSearch){
 return runtime.db.transaction().execute(async db=>{
  const actor=await authorizePeople(db,request,'people.read');let query=queryPeople(db).where('p.archived_at',input.archived?'is not':'is',null);
  if(input.after)query=query.where('p.id','>',input.after);
  if(input.query){const value='%'+input.query.replace(/[\\%_]/gu,c=>'\\'+c)+'%';query=query.where(eb=>eb.or([eb('p.name','ilike',value),eb('p.phone','ilike',value)]));}
  if(input.document){try{const d=normalizeIdentityDocument(input.document);query=query.where('i.number_hmac','=',requirePersonalData(runtime).identity.fingerprint(d.type,d.number));}catch(e){if(e instanceof IdentityValidationError)throw new ApiFailure(400,'IDENTITY_INVALID');throw e;}}
  const rows=await query.orderBy('p.id').limit(51).execute(),items=rows.slice(0,50).map(personDto);
  await peopleAudit(runtime,db,request,actor.id,'people.searched',actor.id,{count:items.length,archived:input.archived,hasQuery:input.query.length>0,hasDocument:!!input.document});
  return PeopleResponseSchema.parse({items,nextCursor:rows.length>50?items.at(-1)!.id:null});
 });
}
export async function personVisits(runtime:Runtime,request:FastifyRequest,id:string,after?:string){
 return runtime.db.transaction().setIsolationLevel('repeatable read').execute(async db=>{
  const actor=await authorizePeople(db,request,'people.read');await personView(db,id);
  let query=db.selectFrom('reservation_member as m').innerJoin('reservation as r','r.id','m.reservation_id').selectAll('m').select(['r.reference','r.source','r.mode']).where('m.person_id','=',id);
  if(after)query=query.where('m.id','>',after);
  const rows=await query.orderBy('m.id').limit(51).execute(),selected=rows.slice(0,50);
  const stays=selected.length?await db.selectFrom('room_stay_occupant as o').innerJoin('room_stay as s','s.id','o.room_stay_id').innerJoin('room as room','room.id','s.room_id').select(['o.member_id','s.id','s.room_id','room.number','o.during','o.empty_on','o.active','o.release_kind','s.status','o.actual_check_in_at','o.actual_check_out_at']).where('o.member_id','in',selected.map(m=>m.id)).orderBy('s.id').limit(25001).execute():[];
  if(stays.length>25000||selected.some(member=>stays.filter(stay=>stay.member_id===member.id).length>500))throw new ApiFailure(413,'REPORT_TOO_LARGE');
  const items=selected.map(m=>({memberId:m.id,reservationId:m.reservation_id,reference:m.reference,source:m.source,mode:m.mode,during:dateInterval(m.during),status:m.status,name:m.name_snapshot,gender:m.gender_snapshot,phone:m.phone_snapshot,document:m.document_type_snapshot&&m.document_masked_snapshot?{protected:true,type:m.document_type_snapshot,masked:m.document_masked_snapshot}:{protected:false,type:null,masked:null},stays:stays.filter(s=>s.member_id===m.id).map(s=>({id:s.id,roomId:s.room_id,roomNumber:s.number,during:s.during==='empty'?{from:s.empty_on!,to:s.empty_on!}:dateInterval(s.during),status:s.active?(s.actual_check_in_at!==null&&s.actual_check_out_at===null?'IN_HOUSE':'RESERVED'):(s.release_kind??s.status),actualCheckInAt:s.actual_check_in_at?.toISOString()??null,actualCheckOutAt:s.actual_check_out_at?.toISOString()??null}))}));
  await peopleAudit(runtime,db,request,actor.id,'people.visits.viewed',id,asJson({count:items.length}));
  return PersonVisitsResponseSchema.parse({items,nextCursor:rows.length>50?selected.at(-1)!.id:null});
 });
}
