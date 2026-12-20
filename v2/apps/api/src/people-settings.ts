import { sql } from 'kysely';
import type { FastifyRequest } from 'fastify';
import { IdentityRotationInputSchema, IdentityRotationResponseSchema, PeopleSettingsInputSchema, PeopleSettingsResponseSchema, PeopleSettingsWriteResponseSchema } from '@hms/contracts';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { asJson } from './inventory-common.js';
import { requirePersonalData } from './reservation-common.js';
import { authorizePeople, encryptedPersonalSchema, peopleAudit, peopleWrite } from './people-common.js';
export async function readPeopleSettings(runtime:Runtime,request:FastifyRequest){
 return runtime.db.transaction().execute(async db=>{const actor=await authorizePeople(db,request,'people.settings.manage');const row=await db.selectFrom('retention_policy').selectAll().where('singleton','=',true).executeTakeFirstOrThrow();await peopleAudit(runtime,db,request,actor.id,'people.settings.viewed',actor.id,{version:row.version});return PeopleSettingsResponseSchema.parse({settings:{version:row.version,identityRetentionDays:row.identity_retention_days,phoneRetentionDays:row.phone_retention_days,exportRetentionHours:row.export_retention_hours,autoDeleteEnabled:false,activeKeyVersion:runtime.personalData?.activeKeyVersion??null,availableIdentityKeyVersions:runtime.personalData?.availableIdentityKeyVersions??[]}});});
}
export async function updatePeopleSettings(runtime:Runtime,request:FastifyRequest,input:ReturnType<typeof PeopleSettingsInputSchema.parse>){
 const parsed=PeopleSettingsInputSchema.parse(input);
 return peopleWrite(runtime,request,'people.settings.updated',parsed,async(db,actor)=>{
  const before=await db.selectFrom('retention_policy').selectAll().where('singleton','=',true).forUpdate().executeTakeFirstOrThrow();if(before.version!==parsed.expectedVersion)throw new ApiFailure(409,'STALE_VERSION',{field:'version'});
  const next=await db.updateTable('retention_policy').set({identity_retention_days:parsed.identityRetentionDays,phone_retention_days:parsed.phoneRetentionDays,export_retention_hours:parsed.exportRetentionHours,auto_delete_enabled:false,version:sql<number>`version+1`,updated_at:sql<Date>`clock_timestamp()`}).where('singleton','=',true).returning('version').executeTakeFirstOrThrow();
  return{status:200,body:asJson(PeopleSettingsWriteResponseSchema.parse(next)),id:actor,audit:asJson({before:{version:before.version,identityRetentionDays:before.identity_retention_days,phoneRetentionDays:before.phone_retention_days,exportRetentionHours:before.export_retention_hours,autoDeleteEnabled:false},after:{...parsed,version:next.version}}),notify:false};
 });
}
/** Re-encrypt current guest identities only; old keys remain necessary for historical encrypted artifacts. */
export async function rotatePeopleIdentities(runtime:Runtime,request:FastifyRequest,input:ReturnType<typeof IdentityRotationInputSchema.parse>){
 const parsed=IdentityRotationInputSchema.parse(input);
 return peopleWrite(runtime,request,'people.identities.rotated',parsed,async(db,actor)=>{
  const services=requirePersonalData(runtime);if(parsed.expectedKeyVersion!==undefined&&parsed.expectedKeyVersion!==services.activeKeyVersion)throw new ApiFailure(409,'STALE_VERSION',{field:'activeKeyVersion',restartFromBeginning:true,fields:[{field:'expectedKeyVersion',message:'当前密钥版本已改变，请从头重新轮换。'}]});let query=db.selectFrom('person_identity').selectAll();if(parsed.after)query=query.where('person_id','>',parsed.after);
  // No SKIP LOCKED: advancing a cursor past a locked identity would permanently omit it.
  const rows=await query.orderBy('person_id').limit(100).forUpdate().execute();let changed=0;
  for(const row of rows){let encrypted:ReturnType<typeof services.identity.encrypt>;try{const envelope=encryptedPersonalSchema.parse(row.number_encrypted);if(envelope.keyVersion===services.activeKeyVersion)continue;const number=services.identity.decrypt(envelope,{personId:row.person_id,documentType:row.doc_type});if(services.identity.fingerprint(row.doc_type,number)!==row.number_hmac)throw new Error('IDENTITY_INTEGRITY');encrypted=services.identity.encrypt(number,{personId:row.person_id,documentType:row.doc_type});}catch{throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');}await db.updateTable('person_identity').set({number_encrypted:asJson(encrypted),updated_at:sql<Date>`clock_timestamp()`}).where('person_id','=',row.person_id).execute();changed++;}
  const last=rows.at(-1)?.person_id;const hasNext=last?await db.selectFrom('person_identity').select('person_id').where('person_id','>',last).limit(1).executeTakeFirst():undefined;
  const result=IdentityRotationResponseSchema.parse({changed,inspected:rows.length,nextCursor:hasNext?last:null,activeKeyVersion:services.activeKeyVersion});
  return{status:200,body:asJson(result),id:actor,audit:asJson({...result,scope:'CURRENT_PERSON_IDENTITIES',reason:parsed.reason}),notify:false};
 });
}
