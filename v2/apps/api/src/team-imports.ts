import { safeReservationPersonalTextResponse } from './reservation-personal-response.js';
import { lockBlacklistCatalog } from './blacklist-lock.js';
import { assertReservationPersonalText } from './reservation-personal-text.js';
import type { Selectable } from 'kysely';
import { TeamRosterImportPreviewResponseSchema,TeamRosterImportCommitResponseSchema } from '@hms/contracts';
import { ProtectedTeamRosterImportPayloadSchema,ProtectedDraftPayloadSchema } from '@hms/contracts/server';
import { decodeBoundedBase64Upload,parseTeamRosterWorkbook,type EncryptedRosterImportPayload } from '@hms/domain/server';
import type { TeamRosterImportBatchTable } from '@hms/db';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { asJson,requireVersion } from './inventory-common.js';
import { requirePersonalData,type ReservationDatabase,type ReservationTransaction,type ReservationChange } from './reservation-common.js';
import { decryptDraft,draftResponse } from './reservation-drafts.js';
import { validateTeamImport } from './team-import-validation.js';
type Batch=Selectable<TeamRosterImportBatchTable>;
const consumedReason='该草稿已用于建立订单，请打开订单的修改名单草稿后导入。';
function ensureWritableDraft(draft:{reservation_id:string|null;reservation_version:number|null}){if(draft.reservation_id!==null&&draft.reservation_version===null)throw new ApiFailure(409,'RESERVATION_STATE_CONFLICT',{reason:consumedReason});}
function decryptImport(runtime:Runtime,batch:Batch){if(batch.retired_at)throw new ApiFailure(410,'RETAINED_DATA_EXPIRED');return ProtectedTeamRosterImportPayloadSchema.parse(requirePersonalData(runtime).imports.decrypt(batch.payload_encrypted as unknown as EncryptedRosterImportPayload,{batchId:batch.id,actorId:batch.actor_id,draftId:batch.draft_id}));}
async function batchView(db:ReservationDatabase,runtime:Runtime,batch:Batch){
 const row=await db.selectFrom('reservation_draft').selectAll().where('id','=',batch.draft_id).where('actor_id','=',batch.actor_id).executeTakeFirstOrThrow();
 const payload=decryptImport(runtime,batch),draft=decryptDraft(runtime,row);const importedIds=new Set(batch.state==='IMPORTED'?payload.rows.map(r=>r.memberId):[]);
 const validation=await validateTeamImport(db,runtime,payload,{...draft,members:draft.members.filter(m=>!importedIds.has(m.id))},row.reservation_id);
 if(batch.state==='PREVIEW'&&row.reservation_id!==null&&row.reservation_version===null)validation.errors.push({rowNumber:0,column:'文件',code:'RESERVATION_STATE_CONFLICT',message:consumedReason,relatedRowNumbers:[],relatedMemberIds:[]});
 if(batch.state==='PREVIEW'&&row.version!==batch.expected_draft_version)validation.errors.push({rowNumber:0,column:'文件',code:'IMPORT_STALE',message:'预检后草稿已有变动，请以最新草稿重新上传预检。',relatedRowNumbers:[],relatedMemberIds:[]});
 if(batch.state==='PREVIEW'&&batch.expires_at.getTime()<=Date.now())validation.errors.push({rowNumber:0,column:'文件',code:'IMPORT_EXPIRED',message:'预检已过期，请重新保存草稿后上传预检。',relatedRowNumbers:[],relatedMemberIds:[]});
 return TeamRosterImportPreviewResponseSchema.parse({batchId:batch.id,version:batch.version,state:batch.state,draftId:batch.draft_id,draftVersion:batch.expected_draft_version,expiresAt:batch.expires_at.toISOString(),...validation,canCommit:batch.state==='PREVIEW'&&validation.canCommit&&validation.errors.length===0});
}
export async function ownTeamImport(db:ReservationDatabase,runtime:Runtime,batchId:string,actorId:string){const batch=await db.selectFrom('team_roster_import_batch').selectAll().where('id','=',batchId).where('actor_id','=',actorId).executeTakeFirst();if(!batch)throw new ApiFailure(404,'NOT_FOUND');return batchView(db,runtime,batch);}
export async function previewTeamImport(db:ReservationTransaction,runtime:Runtime,batchId:string,actorId:string,input:{draftId:string;expectedDraftVersion:number;filename:string;contentBase64:string}):Promise<ReservationChange>{
 const personal=requirePersonalData(runtime);
 await lockBlacklistCatalog(db,'share');
 const draft=await db.selectFrom('reservation_draft').selectAll().where('id','=',input.draftId).where('actor_id','=',actorId).forUpdate().executeTakeFirst();if(!draft)throw new ApiFailure(404,'NOT_FOUND');requireVersion(draft.version,input.expectedDraftVersion);ensureWritableDraft(draft);
 const draftPayload=decryptDraft(runtime,draft);if(draftPayload.source!=='TEAM')throw new ApiFailure(409,'RESERVATION_STATE_CONFLICT',{reason:'名单导入只用于团队草稿。'});
 let bytes:Uint8Array;try{bytes=decodeBoundedBase64Upload(input.contentBase64);}catch{throw new ApiFailure(400,'IMPORT_INVALID',{reason:'请选择未超过2MiB的有效XLSX文件。'});}
 const contentHmac=personal.fingerprintImport(bytes);
 const existing=await db.selectFrom('team_roster_import_batch').selectAll().where('id','=',batchId).executeTakeFirst();
 if(existing){if(existing.actor_id!==actorId)throw new ApiFailure(404,'NOT_FOUND');if(existing.draft_id!==draft.id||existing.content_hmac!==contentHmac||existing.expected_draft_version!==input.expectedDraftVersion)throw new ApiFailure(409,'IMPORT_STALE');return {status:200,body:asJson(await batchView(db,runtime,existing)),entityType:'team_roster_import_batch',entityId:batchId,audit:{},notify:false,recordAudit:false};}
 const duplicate=await db.selectFrom('team_roster_import_batch').select('id').where('actor_id','=',actorId).where('draft_id','=',draft.id).where('content_hmac','=',contentHmac).where(eb=>eb.or([eb('state','=','IMPORTED'),eb('expected_draft_version','=',draft.version)])).executeTakeFirst();
 if(duplicate)throw new ApiFailure(409,'IMPORT_DUPLICATE_BATCH',{batchId:duplicate.id});
 const payload=/\.xlsx$/iu.test(input.filename)?await parseTeamRosterWorkbook(bytes):ProtectedTeamRosterImportPayloadSchema.parse({rows:[],errors:[{rowNumber:0,column:'文件',code:'XLSX_REQUIRED',message:'请选择Excel .xlsx文件。',relatedRowNumbers:[],relatedMemberIds:[]}]});
 const validation=await validateTeamImport(db,runtime,payload,draftPayload,draft.reservation_id);
 // Persist the precise preflight errors inside AEAD, including duplicate identities in the original draft.
 const envelope=personal.imports.encrypt({...payload,errors:validation.errors},{batchId,actorId,draftId:draft.id});
 const expires=new Date(Date.now()+30*60*1000);
 const batch=await db.insertInto('team_roster_import_batch').values({id:batchId,actor_id:actorId,draft_id:draft.id,expected_draft_version:draft.version,content_hmac:contentHmac,payload_encrypted:asJson(envelope),row_count:payload.rows.length,expires_at:expires}).returningAll().executeTakeFirstOrThrow();
 if(payload.rows.length)await db.insertInto('team_roster_import_row').values(payload.rows.map(r=>{const codes=[...new Set(validation.errors.filter(e=>e.rowNumber===r.rowNumber).map(e=>e.code))];return {batch_id:batchId,row_number:r.rowNumber,member_id:r.memberId,valid:codes.length===0,error_codes:codes};})).execute();
 const response=TeamRosterImportPreviewResponseSchema.parse({batchId,version:batch.version,state:batch.state,draftId:draft.id,draftVersion:draft.version,expiresAt:expires.toISOString(),...validation});
 return {status:200,body:asJson(response),entityType:'team_roster_import_batch',entityId:batchId,audit:{draftId:draft.id,rowCount:payload.rows.length,errorCount:validation.errors.length},notify:false};
}
export async function commitTeamImport(db:ReservationTransaction,runtime:Runtime,batchId:string,actorId:string,input:{expectedBatchVersion:number;expectedDraftVersion:number}):Promise<ReservationChange>{
 const personal=requirePersonalData(runtime);
 await lockBlacklistCatalog(db,'share');
 const found=await db.selectFrom('team_roster_import_batch').selectAll().where('id','=',batchId).where('actor_id','=',actorId).executeTakeFirst();if(!found)throw new ApiFailure(404,'NOT_FOUND');
 // Draft then batch is the same lock order as upload; other actors can never own this draft.
 const draft=await db.selectFrom('reservation_draft').selectAll().where('id','=',found.draft_id).where('actor_id','=',actorId).forUpdate().executeTakeFirstOrThrow();
 const batch=await db.selectFrom('team_roster_import_batch').selectAll().where('id','=',batchId).forUpdate().executeTakeFirstOrThrow();
 if(batch.retired_at||draft.retired_at)throw new ApiFailure(410,'RETAINED_DATA_EXPIRED');
 if(batch.state==='IMPORTED')return {status:200,body:await safeReservationPersonalTextResponse(db,runtime,actorId,asJson(TeamRosterImportCommitResponseSchema.parse(batch.imported_response))),entityType:'team_roster_import_batch',entityId:batchId,audit:{},notify:false,recordAudit:false};
 ensureWritableDraft(draft);
 requireVersion(batch.version,input.expectedBatchVersion);requireVersion(draft.version,input.expectedDraftVersion);
 if(draft.version!==batch.expected_draft_version)throw new ApiFailure(409,'IMPORT_STALE');if(batch.expires_at.getTime()<=Date.now())throw new ApiFailure(409,'IMPORT_EXPIRED');
 const payload=decryptImport(runtime,batch),old=decryptDraft(runtime,draft);if(old.source!=='TEAM')throw new ApiFailure(409,'RESERVATION_STATE_CONFLICT');
 const validation=await validateTeamImport(db,runtime,payload,old,draft.reservation_id);if(!validation.canCommit)throw new ApiFailure(400,'IMPORT_INVALID',{errors:validation.errors});
 const next=ProtectedDraftPayloadSchema.parse({...old,members:[...old.members,...payload.rows.map(r=>({id:r.memberId,personId:null,name:r.name,gender:r.gender,phone:r.phone,document:r.document}))]});
 await assertReservationPersonalText(db,runtime,next);
 const saved=await db.updateTable('reservation_draft').set({payload_encrypted:asJson(personal.drafts.encrypt(next,{draftId:draft.id,actorId})),version:draft.version+1,updated_at:new Date()}).where('id','=',draft.id).returningAll().executeTakeFirstOrThrow();
 const response=TeamRosterImportCommitResponseSchema.parse({batchId,importedMemberIds:payload.rows.map(r=>r.memberId),draft:draftResponse(runtime,saved).draft});
 await db.updateTable('team_roster_import_batch').set({state:'IMPORTED',version:batch.version+1,imported_at:new Date(),imported_draft_version:saved.version,imported_response:asJson(response)}).where('id','=',batchId).execute();
 return {status:200,body:asJson(response),entityType:'team_roster_import_batch',entityId:batchId,audit:{draftId:draft.id,draftVersion:saved.version,importedCount:payload.rows.length},notify:false};
}
