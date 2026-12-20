import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { z } from 'zod';
import { ArchivePersonSchema, PersonIdentityResponseSchema, PersonWriteResponseSchema, type CreatePerson, type UpdatePerson, type IdentityDocument } from '@hms/contracts';
import { normalizeIdentityDocument, IdentityValidationError, maskIdentityDocument, containsKnownIdentityText } from '@hms/domain';
import type { FastifyRequest } from 'fastify';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { asJson, requireVersion } from './inventory-common.js';
import { requirePersonalData } from './reservation-common.js';
import { authorizePeople, encryptedPersonalSchema, peopleAudit, peopleWrite, type PeopleTransaction } from './people-common.js';
import { lockBlacklistCatalog } from './blacklist-lock.js';
function normalized(document:IdentityDocument):IdentityDocument{
 try{return normalizeIdentityDocument(document);}catch(error){if(error instanceof IdentityValidationError)throw new ApiFailure(400,'IDENTITY_INVALID');throw error;}
}
function checkPersonalText(input:Pick<CreatePerson,'name'|'preferences'|'remarks'>,numbers:readonly string[]){
 const fields=[['name',input.name],['remarks',input.remarks],...input.preferences.map((value,index)=>[`preferences.${index}`,value])];
 const invalid=fields.filter(([,value])=>containsKnownIdentityText(value!,numbers)).map(([field])=>({field,message:'请把完整证件号码填在专用证件栏，不要写入姓名、偏好或备注。'}));
 if(invalid.length)throw new ApiFailure(400,'VALIDATION_ERROR',{fields:invalid});
}
async function identityLock(db:PeopleTransaction,hash:string){await sql`select pg_advisory_xact_lock(hashtextextended(${`hms.identity:${hash}`},0))`.execute(db);}
async function storeIdentity(db:PeopleTransaction,runtime:Runtime,id:string,document:IdentityDocument,hash:string){
 const masked=maskIdentityDocument(document);if(!masked.protected)throw new Error('IDENTITY_MASK_REQUIRED');
 await db.insertInto('person_identity').values({person_id:id,doc_type:document.type,number_hmac:hash,number_encrypted:asJson(requirePersonalData(runtime).identity.encrypt(document.number,{personId:id,documentType:document.type})),masked:masked.masked})
 .onConflict(oc=>oc.column('person_id').doUpdateSet(eb=>({doc_type:eb.ref('excluded.doc_type'),number_hmac:eb.ref('excluded.number_hmac'),number_encrypted:eb.ref('excluded.number_encrypted'),masked:eb.ref('excluded.masked'),updated_at:new Date()}))).execute();
}
export function createPerson(runtime:Runtime,request:FastifyRequest,input:CreatePerson){
 return peopleWrite(runtime,request,'people.created',input,async db=>{
  await lockBlacklistCatalog(db,'update');
  const document=input.document?normalized(input.document):null,vault=requirePersonalData(runtime).identity;
  const hash=document?vault.fingerprint(document.type,document.number):null;
  if(hash){await identityLock(db,hash);const existing=await db.selectFrom('person_identity as i').innerJoin('person as p','p.id','i.person_id').select(['p.id','p.version','p.archived_at']).where('i.number_hmac','=',hash).forUpdate('p').executeTakeFirst();
   if(existing){if(existing.archived_at)throw new ApiFailure(409,'PERSON_ARCHIVED',{personId:existing.id});return {status:201,body:asJson(PersonWriteResponseSchema.parse({personId:existing.id,version:existing.version,matchedExisting:true})),id:existing.id,audit:{matchedExisting:true,version:existing.version}};}
  }
  checkPersonalText(input,document?[document.number]:[]);
  const id=randomUUID(),row=await db.insertInto('person').values({id,name:input.name,gender:input.gender,phone:input.phone,preferences:input.preferences,remarks:input.remarks}).returning('version').executeTakeFirstOrThrow();
  if(document&&hash)await storeIdentity(db,runtime,id,document,hash);
  return {status:201,body:asJson(PersonWriteResponseSchema.parse({personId:id,version:row.version,matchedExisting:false})),id,audit:{version:row.version,hasDocument:document!==null},notify:true};
 });
}
export function updatePerson(runtime:Runtime,request:FastifyRequest,id:string,input:UpdatePerson){
 return peopleWrite(runtime,request,`people.updated:${id}`,input,async db=>{
  await lockBlacklistCatalog(db,'update');
  const document=input.document.action==='SET'?normalized({type:input.document.type,number:input.document.number}):null;
  const hash=document?requirePersonalData(runtime).identity.fingerprint(document.type,document.number):null;
  if(hash)await identityLock(db,hash);
  const person=await db.selectFrom('person').selectAll().where('id','=',id).forUpdate().executeTakeFirst();if(!person)throw new ApiFailure(404,'NOT_FOUND');
  requireVersion(person.version,input.expectedVersion);
  if(person.archived_at)throw new ApiFailure(409,'PERSON_ARCHIVED',{personId:id});
  const oldIdentity=await db.selectFrom('person_identity').selectAll().where('person_id','=',id).executeTakeFirst();const known=document?[document.number]:[];
  if(oldIdentity){try{const vault=requirePersonalData(runtime).identity;const previous=vault.decrypt(encryptedPersonalSchema.parse(oldIdentity.number_encrypted),{personId:id,documentType:oldIdentity.doc_type});if(vault.fingerprint(oldIdentity.doc_type,previous)!==oldIdentity.number_hmac)throw new Error('IDENTITY_INTEGRITY');known.push(previous);}catch{throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');}}
  checkPersonalText(input,known);
  if(document&&hash){const duplicate=await db.selectFrom('person_identity').select('person_id').where('number_hmac','=',hash).where('person_id','!=',id).executeTakeFirst();if(duplicate)throw new ApiFailure(409,'IDENTITY_CONFLICT',{personId:duplicate.person_id});await storeIdentity(db,runtime,id,document,hash);}
  if(input.document.action==='CLEAR')await db.deleteFrom('person_identity').where('person_id','=',id).execute();
  const version=person.version+1;await db.updateTable('person').set({name:input.name,gender:input.gender,phone:input.phone,preferences:input.preferences,remarks:input.remarks,version,updated_at:new Date()}).where('id','=',id).execute();
  return {status:200,body:asJson(PersonWriteResponseSchema.parse({personId:id,version,matchedExisting:false})),id,audit:{beforeVersion:person.version,version,documentAction:input.document.action},notify:true};
 });
}
export function archivePerson(runtime:Runtime,request:FastifyRequest,id:string,input:z.infer<typeof ArchivePersonSchema>,archived:boolean){
 return peopleWrite(runtime,request,`${archived?'people.archived':'people.restored'}:${id}`,input,async db=>{
  await lockBlacklistCatalog(db,'update');
  const person=await db.selectFrom('person').select(['version','archived_at']).where('id','=',id).forUpdate().executeTakeFirst();if(!person)throw new ApiFailure(404,'NOT_FOUND');
  requireVersion(person.version,input.expectedVersion);
  const version=person.version+1;await db.updateTable('person').set({archived_at:archived?new Date():null,version,updated_at:new Date()}).where('id','=',id).execute();
  return {status:200,body:asJson(PersonWriteResponseSchema.parse({personId:id,version,matchedExisting:false})),id,audit:{beforeVersion:person.version,version,archived,reason:input.reason},notify:true};
 });
}
/** Deliberately never stored in an idempotency response: each authorized disclosure is audited. */
export function readPersonIdentity(runtime:Runtime,request:FastifyRequest,id:string,reason:string){
 return runtime.db.transaction().execute(async db=>{
  const actor=await authorizePeople(db,request,'people.identity.read');
  const identity=await db.selectFrom('person_identity').selectAll().where('person_id','=',id).forShare().executeTakeFirst();if(!identity)throw new ApiFailure(404,'NOT_FOUND');
  let number:string;try{const vault=requirePersonalData(runtime).identity;number=vault.decrypt(encryptedPersonalSchema.parse(identity.number_encrypted),{personId:id,documentType:identity.doc_type});if(vault.fingerprint(identity.doc_type,number)!==identity.number_hmac)throw new Error('IDENTITY_INTEGRITY');}catch{throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');}
  await peopleAudit(runtime,db,request,actor.id,'people.identity.viewed',id,{reason,documentType:identity.doc_type});
  return PersonIdentityResponseSchema.parse({personId:id,document:{type:identity.doc_type,number},viewedAt:new Date().toISOString()});
 });
}
