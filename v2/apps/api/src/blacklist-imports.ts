import { sql } from 'kysely';
import type { z } from 'zod';
import { BlacklistImportResponseSchema,BlacklistImportMutationResponseSchema,type UploadBlacklistImportSchema,type CommitBlacklistImportSchema } from '@hms/contracts';
import { decodeBoundedBase64Upload,parseBlacklistWorkbook,ProtectedBlacklistImportPayloadSchema,type EncryptedDraftPayload } from '@hms/domain/server';
import { maskIdentityDocument } from '@hms/domain';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { asJson,requireVersion } from './inventory-common.js';
import { requirePersonalData,type ReservationTransaction,type ReservationDatabase,type ReservationChange } from './reservation-common.js';
import { saveBlacklistEntry } from './blacklist-entries.js';
async function own(db:ReservationDatabase,id:string,actor:string){const row=await db.selectFrom('blacklist_import_batch').selectAll().select(sql<Date>`clock_timestamp()`.as('now')).where('id','=',id).where('actor_id','=',actor).executeTakeFirst();if(!row)throw new ApiFailure(404,'NOT_FOUND');return row;}
function payload(runtime:Runtime,row:Awaited<ReturnType<typeof own>>){try{return ProtectedBlacklistImportPayloadSchema.parse(requirePersonalData(runtime).blacklistImports.decrypt(row.payload_encrypted as unknown as EncryptedDraftPayload,{batchId:row.id,actorId:row.actor_id}));}catch{throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');}}
export async function readBlacklistImport(db:ReservationDatabase,runtime:Runtime,id:string,actor:string){const row=await own(db,id,actor),data=payload(runtime,row);return BlacklistImportResponseSchema.parse({batch:{id:row.id,version:row.version,state:row.state==='PREVIEW'&&row.expires_at<=row.now?'EXPIRED':row.state,expiresAt:row.expires_at.toISOString(),rows:data.rows.map(r=>({...r,document:maskIdentityDocument(r.document)})),errors:data.errors,entryIds:row.entry_ids}});}
function change(row:{id:string;version:number;state:'PREVIEW'|'IMPORTED'},count:number):ReservationChange{return {status:200,body:asJson(BlacklistImportMutationResponseSchema.parse({batch:{id:row.id,version:row.version,state:row.state}})),entityType:'blacklist_import',entityId:row.id,audit:{version:row.version,state:row.state,rowCount:count},notify:false};}
export async function previewBlacklistImport(db:ReservationTransaction,runtime:Runtime,id:string,actor:string,input:z.infer<typeof UploadBlacklistImportSchema>){
 const personal=requirePersonalData(runtime);let bytes:Uint8Array;try{bytes=decodeBoundedBase64Upload(input.contentBase64);}catch{throw new ApiFailure(400,'IMPORT_INVALID');}const hash=personal.fingerprintRequest(`blacklist-file:${Buffer.from(bytes).toString('base64')}`);
 await sql`select pg_advisory_xact_lock(hashtextextended(${`hms.blacklist-import:${id}`},0))`.execute(db);
 const old=await db.selectFrom('blacklist_import_batch').selectAll().where('id','=',id).executeTakeFirst();if(old){if(old.actor_id!==actor)throw new ApiFailure(404,'NOT_FOUND');if(old.content_hmac!==hash)throw new ApiFailure(409,'IDEMPOTENCY_CONFLICT');return change(old,payload(runtime,await own(db,id,actor)).rows.length);}
 const duplicate=await db.selectFrom('blacklist_import_batch').select('id').where('actor_id','=',actor).where('content_hmac','=',hash).where(eb=>eb.or([eb('state','=','IMPORTED'),eb('expires_at','>',sql<Date>`clock_timestamp()`)] )).executeTakeFirst();if(duplicate)throw new ApiFailure(409,'IMPORT_DUPLICATE_BATCH',{batchId:duplicate.id});
 const data=await parseBlacklistWorkbook(bytes);const encrypted=personal.blacklistImports.encrypt(data,{batchId:id,actorId:actor});
 const row=await db.insertInto('blacklist_import_batch').values({id,actor_id:actor,content_hmac:hash,payload_encrypted:asJson(encrypted),expires_at:sql<Date>`clock_timestamp()+interval '30 minutes'`}).returningAll().executeTakeFirstOrThrow();return change(row,data.rows.length);
}
export async function commitBlacklistImport(db:ReservationTransaction,runtime:Runtime,id:string,actor:string,input:z.infer<typeof CommitBlacklistImportSchema>){
 await db.selectFrom('blacklist_import_batch').select('id').where('id','=',id).where('actor_id','=',actor).forUpdate().execute();const row=await own(db,id,actor),data=payload(runtime,row);if(row.state==='IMPORTED')return change(row,data.rows.length);requireVersion(row.version,input.expectedVersion);if(row.expires_at<=row.now)throw new ApiFailure(409,'IMPORT_EXPIRED');if(data.errors.length||!data.rows.length)throw new ApiFailure(400,'IMPORT_INVALID',{errors:data.errors});
 const ids:string[]=[];for(const entry of data.rows){const result=await saveBlacklistEntry(db,runtime,actor,{name:entry.name,dharmaName:entry.dharmaName,phone:entry.phone,reason:entry.reason,document:entry.document?{action:'SET',...entry.document}:{action:'CLEAR'}},undefined,entry.id);ids.push(result.entityId);}
 const updated=await db.updateTable('blacklist_import_batch').set({state:'IMPORTED',version:row.version+1,entry_ids:ids}).where('id','=',id).returningAll().executeTakeFirstOrThrow();return change(updated,ids.length);
}
