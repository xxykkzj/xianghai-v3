import { DraftResponseSchema, TeamRosterImportPreviewResponseSchema } from '@hms/contracts';
import { ProtectedDraftPayloadSchema, ProtectedTeamRosterImportPayloadSchema } from '@hms/contracts/server';
import { containsKnownIdentityText } from '@hms/domain';
import type { EncryptedDraftPayload, EncryptedRosterImportPayload } from '@hms/domain/server';
import type { JsonValue } from '@hms/db';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { requirePersonalData, type ReservationDatabase } from './reservation-common.js';
import { assertReservationDraftText, loadKnownPersonNumbers } from './reservation-personal-text.js';
function object(value:JsonValue|undefined):value is Record<string,JsonValue>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
const invalid=()=>new ApiFailure(400,'VALIDATION_ERROR');
async function draftContext(db:ReservationDatabase,runtime:Runtime,actorId:string,draftId:string,additionalIds:readonly string[]=[]){
 const row=await db.selectFrom('reservation_draft').selectAll().where('id','=',draftId).where('actor_id','=',actorId).executeTakeFirst();if(!row)throw invalid();if(row.retired_at)throw new ApiFailure(410,'RETAINED_DATA_EXPIRED');
 const payload=ProtectedDraftPayloadSchema.parse(requirePersonalData(runtime).drafts.decrypt(row.payload_encrypted as unknown as EncryptedDraftPayload,{draftId,actorId}));
 // Consumed/edit drafts retain server-side reservation identity even when old projected members had no personId.
 const historicalIds=row.reservation_id?(await db.selectFrom('reservation_member').select('person_id').where('reservation_id','=',row.reservation_id).execute()).map(member=>member.person_id):[];
 const numbers=[...payload.members.flatMap(member=>member.document?[member.document.number]:[]),...await loadKnownPersonNumbers(db,runtime,[...additionalIds,...historicalIds,...payload.members.flatMap(member=>member.personId?[member.personId]:[])])];
 return {payload,numbers};
}
async function batchContext(db:ReservationDatabase,runtime:Runtime,actorId:string,batchId:string){
 const row=await db.selectFrom('team_roster_import_batch').select(['draft_id','payload_encrypted','retired_at']).where('id','=',batchId).where('actor_id','=',actorId).executeTakeFirst();if(!row)throw invalid();if(row.retired_at)throw new ApiFailure(410,'RETAINED_DATA_EXPIRED');
 const payload=ProtectedTeamRosterImportPayloadSchema.parse(requirePersonalData(runtime).imports.decrypt(row.payload_encrypted as unknown as EncryptedRosterImportPayload,{batchId,actorId,draftId:row.draft_id}));
 const draft=await draftContext(db,runtime,actorId,row.draft_id);
 return {draftId:row.draft_id,payload,numbers:[...draft.numbers,...payload.rows.flatMap(item=>item.document?[item.document.number]:[])]};
}
export async function safeReservationPersonalTextResponse(db:ReservationDatabase,runtime:Runtime,actorId:string,body:JsonValue):Promise<JsonValue>{
 if(!object(body))return body;
 if(object(body['draft'])&&'payload' in body['draft']){
  const result=DraftResponseSchema.shape.draft.safeParse(body['draft']);if(!result.success)throw invalid();const draft=result.data;
  const context=await draftContext(db,runtime,actorId,draft.id,draft.payload.members.flatMap(member=>member.personId?[member.personId]:[]));
  const numbers=[...context.numbers];
  if(typeof body['batchId']==='string'){const batch=await batchContext(db,runtime,actorId,body['batchId']);if(batch.draftId!==draft.id)throw invalid();numbers.push(...batch.numbers);}
  // The historical DTO contains only masks. Check its exact text against authenticated source/current identities.
  const projected=ProtectedDraftPayloadSchema.parse({...draft.payload,members:draft.payload.members.map(member=>({...member,document:null}))});
  assertReservationDraftText(projected,numbers);
  return body;
 }
 if(typeof body['batchId']==='string'&&Array.isArray(body['rows'])){
  const result=TeamRosterImportPreviewResponseSchema.safeParse(body);if(!result.success)throw invalid();const view=result.data,batch=await batchContext(db,runtime,actorId,view.batchId);if(batch.draftId!==view.draftId)throw invalid();
  const rejectedNames=new Set(batch.payload.errors.filter(error=>error.column==='姓名').map(error=>error.rowNumber));
  const unsafe=view.rows.filter(row=>containsKnownIdentityText(row.name,batch.numbers)||(row.name!==''&&rejectedNames.has(row.rowNumber)));
  if(unsafe.length)throw new ApiFailure(400,'VALIDATION_ERROR',{fields:unsafe.map(row=>({field:`rows.${row.rowNumber}.name`,message:'请把证件号码填在专用证件栏，不要写入姓名。'}))});
 }
 return body;
}
