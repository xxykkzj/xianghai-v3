import { assertReservationDraftText, knownIdentityNumbers } from './reservation-personal-text.js';
import { lockBlacklistCatalog } from './blacklist-lock.js';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Insertable } from 'kysely';
import type { PersonTable, PersonIdentityTable, ReservationMemberTable } from '@hms/db';
import { maskIdentityDocument } from '@hms/domain';
import type { ProtectedDraftPayload } from '@hms/domain/server';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { asJson } from './inventory-common.js';
import { pgRange, requirePersonalData, type ReservationTransaction } from './reservation-common.js';
/** Reliable identities are matched in bulk; name/telephone alone never merge people. */
export async function persistMembers(db:ReservationTransaction,runtime:Runtime,reservationId:string,payload:ProtectedDraftPayload,preserveMemberIds:ReadonlySet<string>=new Set()){
 await lockBlacklistCatalog(db,'share');
 const vault=requirePersonalData(runtime).identity;
 const hashes=new Map(payload.members.flatMap(m=>m.document?[[m.id,vault.fingerprint(m.document.type,m.document.number)] as const]:[]));
 const fingerprints=[...hashes.values()];
 if(new Set(fingerprints).size!==fingerprints.length)throw new ApiFailure(400,'IDENTITY_CONFLICT',{reason:'名单内存在重复证件，请核对标出的成员。'});
 if(fingerprints.length)await sql`select pg_advisory_xact_lock(hashtextextended(locked.key,0)) from (select unnest(${fingerprints.map(h=>`hms.identity:${h}`)}::text[]) key order by key) locked`.execute(db);
 const old=await db.selectFrom('reservation_member').selectAll().where('reservation_id','=',reservationId).execute();const oldById=new Map(old.map(m=>[m.id,m]));
 const matched=fingerprints.length?await db.selectFrom('person_identity').selectAll().where('number_hmac','in',fingerprints).execute():[];
 const byHash=new Map(matched.map(i=>[i.number_hmac,i]));
 const personIds=[...new Set([...matched.map(i=>i.person_id),...old.map(m=>m.person_id),...payload.members.flatMap(m=>m.personId?[m.personId]:[])])];
 const [people,identities]=personIds.length?await Promise.all([
  db.selectFrom('person').selectAll().where('id','in',personIds).where('archived_at','is',null).execute(),
  db.selectFrom('person_identity').selectAll().where('person_id','in',personIds).execute(),
 ]):[[],[]];
 assertReservationDraftText(payload,knownIdentityNumbers(runtime,identities));
 const peopleById=new Map(people.map(p=>[p.id,p]));const identityByPerson=new Map(identities.map(i=>[i.person_id,i]));
 const seen=new Set<string>(),newPeople:Insertable<PersonTable>[]=[],newIdentities:Insertable<PersonIdentityTable>[]=[],members:Insertable<ReservationMemberTable>[]=[];
 for(const member of payload.members){
  if(!member.name.trim())throw new ApiFailure(400,'VALIDATION_ERROR',{fields:[{field:`members.${member.id}.name`,message:'请填写这位名单成员的姓名。'}]});
  const oldMember=oldById.get(member.id),hash=hashes.get(member.id);let identity=hash?byHash.get(hash):undefined;
  let personId=identity?.person_id??member.personId??oldMember?.person_id;
  if(identity&&member.personId&&identity.person_id!==member.personId)throw new ApiFailure(409,'IDENTITY_CONFLICT',{memberId:member.id});
  if(oldMember&&personId&&oldMember.person_id!==personId)throw new ApiFailure(409,'IDENTITY_CONFLICT',{memberId:member.id});
  if(personId){if(!peopleById.has(personId))throw new ApiFailure(404,'NOT_FOUND');const current=identityByPerson.get(personId);if(current&&hash&&current.number_hmac!==hash)throw new ApiFailure(409,'IDENTITY_CONFLICT',{memberId:member.id});identity??=current;}
  else{personId=randomUUID();newPeople.push({id:personId,name:member.name,gender:member.gender,phone:member.phone});}
  if(seen.has(personId))throw new ApiFailure(400,'IDENTITY_CONFLICT',{memberId:member.id,reason:'同一客档不能在本单名单里重复出现。'});seen.add(personId);
  if(preserveMemberIds.has(member.id)){if(!oldMember)throw new ApiFailure(409,'RESERVATION_STATE_CONFLICT');continue;}
  let documentType=member.document?identity?.doc_type??null:null,documentMasked=member.document?identity?.masked??null:null;
  if(!identity&&member.document){const masked=maskIdentityDocument(member.document);if(!masked.protected)throw new Error('IDENTITY_MASK_REQUIRED');documentType=member.document.type;documentMasked=masked.masked;
   newIdentities.push({person_id:personId,doc_type:member.document.type,number_encrypted:asJson(vault.encrypt(member.document.number,{personId,documentType:member.document.type})),number_hmac:hash!,masked:masked.masked});}
  members.push({id:member.id,reservation_id:reservationId,person_id:personId,during:pgRange(payload.during),name_snapshot:member.name,gender_snapshot:member.gender,phone_snapshot:member.phone,document_type_snapshot:documentType,document_masked_snapshot:documentMasked,document_hmac_snapshot:oldMember?.document_hmac_snapshot??identity?.number_hmac??hash??null,status:'ACTIVE',cancellation_event_id:null});
 }
 if(newPeople.length)await db.insertInto('person').values(newPeople).execute();
 if(newIdentities.length)await db.insertInto('person_identity').values(newIdentities).execute();
 if(members.length){const saved=await db.insertInto('reservation_member').values(members).onConflict(oc=>oc.column('id').doUpdateSet(eb=>({during:eb.ref('excluded.during'),name_snapshot:eb.ref('excluded.name_snapshot'),gender_snapshot:eb.ref('excluded.gender_snapshot'),phone_snapshot:eb.ref('excluded.phone_snapshot'),document_type_snapshot:eb.ref('excluded.document_type_snapshot'),document_masked_snapshot:eb.ref('excluded.document_masked_snapshot'),document_hmac_snapshot:sql<string|null>`coalesce(reservation_member.document_hmac_snapshot,excluded.document_hmac_snapshot)`,status:'ACTIVE',cancellation_event_id:null,version:sql<number>`reservation_member.version+1`,updated_at:new Date()})).where('reservation_member.reservation_id','=',reservationId)).returning('id').execute();if(saved.length!==members.length)throw new ApiFailure(409,'RESERVATION_STATE_CONFLICT',{reason:'名单成员编号已被另一订单使用，请重新打开草稿。'});}
 const desired=new Set(payload.members.map(m=>m.id));const removed=old.filter(m=>m.status!=='REMOVED'&&!desired.has(m.id));
 if(removed.length)await db.updateTable('reservation_member').set({status:'REMOVED',cancellation_event_id:null,version:sql<number>`version+1`,updated_at:new Date()}).where('id','in',removed.map(m=>m.id)).execute();
}
