import type { EncryptedIdentity } from '@hms/domain/server';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { BlacklistEntryResponseSchema,BlacklistEntriesResponseSchema,BlacklistMutationResponseSchema,type BlacklistEntryInput,type UpdateBlacklistEntrySchema,type BlacklistListQuerySchema,type ProtectedDocument } from '@hms/contracts';
import { normalizeIdentityDocument,maskIdentityDocument,redactSensitiveText,containsKnownIdentityText } from '@hms/domain';
import type { Selectable } from 'kysely';
import type { BlacklistEntryTable } from '@hms/db';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { asJson,requireVersion } from './inventory-common.js';
import { requirePersonalData,type ReservationDatabase,type ReservationTransaction,type ReservationChange } from './reservation-common.js';
import { lockBlacklistCatalog } from './blacklist-lock.js';
function entryView(e:Selectable<BlacklistEntryTable>){const document:ProtectedDocument=e.document_type&&e.document_masked?{protected:true,type:e.document_type,masked:e.document_masked}:{protected:false,type:null,masked:null};return {id:e.id,version:e.version,name:redactSensitiveText(e.name),dharmaName:e.dharma_name?redactSensitiveText(e.dharma_name):null,phone:e.phone,reason:redactSensitiveText(e.reason),active:e.active,document,hasLegacyDocument:!!e.number_hmac&&!e.document_type,createdAt:e.created_at.toISOString(),updatedAt:e.updated_at.toISOString()};}
export async function readBlacklistEntry(db:ReservationDatabase,id:string){const row=await db.selectFrom('blacklist_entry').selectAll().where('id','=',id).executeTakeFirst();if(!row)throw new ApiFailure(404,'NOT_FOUND');return BlacklistEntryResponseSchema.parse({entry:entryView(row)});}
export async function listBlacklistEntries(db:ReservationDatabase,input:z.infer<typeof BlacklistListQuerySchema>){let q=db.selectFrom('blacklist_entry').selectAll().where('id','>',input.after??'00000000-0000-0000-0000-000000000000');if(input.active!=='all')q=q.where('active','=',input.active==='true');if(input.search){const search=`%${input.search.replace(/[\\%_]/g,'\\$&')}%`;q=q.where(eb=>eb.or([eb('name','ilike',search),eb('dharma_name','ilike',search)]));}const rows=await q.orderBy('id').limit(101).execute();return BlacklistEntriesResponseSchema.parse({entries:rows.slice(0,100).map(entryView),nextCursor:rows.length>100?rows[99]!.id:null});}
export async function saveBlacklistEntry(db:ReservationTransaction,runtime:Runtime,actor:string,input:BlacklistEntryInput|z.infer<typeof UpdateBlacklistEntrySchema>,id?:string,createId?:string):Promise<ReservationChange>{
 await lockBlacklistCatalog(db,'update');const key=id??createId??randomUUID();const before=id?await db.selectFrom('blacklist_entry').selectAll().where('id','=',id).forUpdate().executeTakeFirst():undefined;if(id&&!before)throw new ApiFailure(404,'NOT_FOUND');if(before){if(!('expectedVersion'in input))throw new ApiFailure(400,'VALIDATION_ERROR');requireVersion(before.version,input.expectedVersion);}
 const personal=requirePersonalData(runtime);let identity={document_type:before?.document_type??null,number_encrypted:before?.number_encrypted??null,number_hmac:before?.number_hmac??null,document_masked:before?.document_masked??null};
 if(input.document.action==='CLEAR')identity={document_type:null,number_encrypted:null,number_hmac:null,document_masked:null};
 if(input.document.action==='KEEP'&&!before)throw new ApiFailure(400,'VALIDATION_ERROR');
 if(input.document.action==='SET'){let doc;try{doc=normalizeIdentityDocument({type:input.document.type,number:input.document.number});}catch{throw new ApiFailure(400,'IDENTITY_INVALID',{field:'document'});}identity={document_type:doc.type,number_encrypted:asJson(personal.identity.encrypt(doc.number,{personId:`blacklist:${key}`,documentType:doc.type})),number_hmac:personal.identity.fingerprint(doc.type,doc.number),document_masked:maskIdentityDocument(doc).masked};}
 const knownNumbers:string[]=[];if(before?.number_encrypted&&before.document_type){try{knownNumbers.push(personal.identity.decrypt(before.number_encrypted as unknown as EncryptedIdentity,{personId:`blacklist:${key}`,documentType:before.document_type}));}catch{throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');}}
 if(input.document.action==='SET')knownNumbers.push(input.document.number);
 const unsafeFields=Object.entries({name:input.name,dharmaName:input.dharmaName,reason:input.reason}).filter(([,value])=>value!==null&&containsKnownIdentityText(value,knownNumbers)).map(([field])=>({field,message:'证件号码只能填写在证件专用字段，请清除文字中的证件内容。'}));
 if(unsafeFields.length)throw new ApiFailure(400,'VALIDATION_ERROR',{fields:unsafeFields});
 const values={name:input.name,dharma_name:input.dharmaName,phone:input.phone||null,reason:input.reason,...identity};
 const entry=before?await db.updateTable('blacklist_entry').set({...values,active:'active'in input?input.active:before.active}).where('id','=',key).returning(['id','version','active']).executeTakeFirstOrThrow():await db.insertInto('blacklist_entry').values({id:key,...values,created_by:actor}).returning(['id','version','active']).executeTakeFirstOrThrow();
 return {status:before?200:201,body:asJson(BlacklistMutationResponseSchema.parse({entry:{id:entry.id,version:entry.version}})),entityType:'blacklist_entry',entityId:entry.id,audit:{version:entry.version,active:entry.active,documentAction:input.document.action},notify:false};
}
