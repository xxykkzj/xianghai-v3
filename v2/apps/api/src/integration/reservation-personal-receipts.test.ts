import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { DraftResponseSchema, ReservationDraftInputSchema, SaveReservationDraftSchema, TeamRosterImportPreviewResponseSchema } from '@hms/contracts';
import { ProtectedTeamRosterImportPayloadSchema } from '@hms/contracts/server';
import { resolveProtectedDraft, type EncryptedRosterImportPayload } from '@hms/domain/server';
import type { JsonValue } from '@hms/db';
import { teamFixture, teamPayload, staff } from './team-test-fixtures.js';
import { asJson } from '../inventory-common.js';
import { requestHash } from '../security.js';
let f:Awaited<ReturnType<typeof teamFixture>>;
beforeAll(async()=>{f=await teamFixture();});afterAll(async()=>f?.app.close());
async function linked(){
 const number='SYNTHDOC'+randomUUID().replaceAll('-','').slice(0,10).toUpperCase(),made=await f.write('/people',{name:'合成旧回执客档',gender:'MALE',phone:null,preferences:[],remarks:'',document:{type:'PASSPORT',number}});expect(made.statusCode).toBe(201);
 const personId=made.json<{personId:string}>().personId,payload=ReservationDraftInputSchema.parse({...teamPayload(1,'PERSON'),members:[{id:randomUUID(),personId,name:'合成保留姓名ABC123',gender:'MALE',phone:null,document:{action:'CLEAR'}}]});
 const draft=await f.draft(payload);return {number,personId,payload,draft};
}
async function receipt(operation:string,input:unknown,response:JsonValue,legacy=false){const key=randomUUID();await f.app.runtime.db.insertInto('idempotency').values({actor_id:staff.front,operation,key,status_code:200,request_hash:legacy?requestHash(input):requestHash({digest:f.app.runtime.personalData!.fingerprintRequest(requestHash(input))}),response}).execute();return {key,before:await f.app.runtime.db.selectFrom('idempotency').selectAll().where('actor_id','=',staff.front).where('key','=',key).executeTakeFirstOrThrow()};}
async function assertUnchanged(saved:Awaited<ReturnType<typeof receipt>>){expect(await f.app.runtime.db.selectFrom('idempotency').selectAll().where('actor_id','=',staff.front).where('key','=',saved.key).executeTakeFirstOrThrow()).toEqual(saved.before);}
async function workbook(){const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('名单');sheet.addRow(['姓名','性别','身份证号','联系电话']);sheet.addRow(['合成旧导入姓名','男','','']);return Buffer.from(await book.xlsx.writeBuffer()).toString('base64');}
describe('IDC-04 RES-07 TEAM-02 historical personal text response boundaries',()=>{
 it.each(['receipt','replay-keyed','replay-legacy'] as const)('old unsafe draft %s rejects without changing the immutable successful receipt',async route=>{
  const context=await linked(),payload={...context.payload,remarks:'旧备注 '+context.number},input=SaveReservationDraftSchema.parse({expectedVersion:0,payload}),oldBody=asJson({draft:{...context.draft,payload:{...context.draft.payload,remarks:payload.remarks}}});
  const envelope=asJson(f.app.runtime.personalData!.drafts.encrypt(resolveProtectedDraft(payload),{draftId:context.draft.id,actorId:staff.front}));await f.app.runtime.db.updateTable('reservation_draft').set({payload_encrypted:envelope}).where('id','=',context.draft.id).execute();
  const saved=await receipt(`reservation.draft.saved:${context.draft.id}`,input,oldBody,route==='replay-legacy');
  const result=route==='receipt'?await f.read('/reservation-operations/'+saved.key):await f.write('/reservation-drafts/'+context.draft.id,input,f.front,'PUT',saved.key);
  expect(result.statusCode,result.body).toBe(400);expect(result.body).not.toContain(context.number);await assertUnchanged(saved);expect((await f.app.runtime.db.selectFrom('reservation_draft').select('payload_encrypted').where('id','=',context.draft.id).executeTakeFirstOrThrow()).payload_encrypted).toEqual(envelope);
  if(route!=='receipt')expect((await f.write('/reservation-drafts/'+context.draft.id,{...input,payload:{...input.payload,remarks:'另一次输入'}},f.front,'PUT',saved.key)).json()).toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
 });
 it.each(['receipt','replay'] as const)('old unsafe import preview %s rejects without rewriting encrypted source or stored result',async route=>{
  const context=await linked(),batchId=randomUUID(),input={draftId:context.draft.id,expectedDraftVersion:context.draft.version,filename:'合成历史.xlsx',contentBase64:await workbook()},preview=await f.write('/team-roster-imports/'+batchId,input,f.front,'PUT');expect(preview.statusCode).toBe(200);const view=TeamRosterImportPreviewResponseSchema.parse(preview.json());
  const batch=await f.app.runtime.db.selectFrom('team_roster_import_batch').selectAll().where('id','=',batchId).executeTakeFirstOrThrow(),oldBody=asJson({...view,rows:view.rows.map(row=>({...row,name:'旧姓名 '+context.number}))}),saved=await receipt(`reservation.team-import.preview:${batchId}`,input,oldBody);
  const result=route==='receipt'?await f.read('/reservation-operations/'+saved.key):await f.write('/team-roster-imports/'+batchId,input,f.front,'PUT',saved.key);expect(result.statusCode,result.body).toBe(400);expect(result.body).not.toContain(context.number);await assertUnchanged(saved);expect(await f.app.runtime.db.selectFrom('team_roster_import_batch').selectAll().where('id','=',batchId).executeTakeFirstOrThrow()).toEqual(batch);
 });
 it.each(['receipt','replay','new-key'] as const)('old imported commit %s cannot bypass current document context',async route=>{
  const context=await linked(),batchId=randomUUID(),uploaded=await f.write('/team-roster-imports/'+batchId,{draftId:context.draft.id,expectedDraftVersion:context.draft.version,filename:'合成已导入.xlsx',contentBase64:await workbook()},f.front,'PUT');expect(uploaded.statusCode).toBe(200);
  const preview=TeamRosterImportPreviewResponseSchema.parse(uploaded.json()),input={expectedBatchVersion:preview.version,expectedDraftVersion:context.draft.version};
  const importedDraft={...context.draft,version:context.draft.version+1,payload:{...context.draft.payload,members:[...context.draft.payload.members,...preview.rows.map(row=>({id:row.memberId,personId:null,name:row.name,gender:row.gender,phone:row.phone,document:row.document}))]}};
  const oldBody={batchId,importedMemberIds:preview.rows.map(row=>row.memberId),draft:{...importedDraft,payload:{...importedDraft.payload,remarks:'旧导入备注 '+context.number}}};
  await f.app.runtime.db.transaction().execute(async db=>{const payload=resolveProtectedDraft({...context.payload,members:[...context.payload.members,...preview.rows.map(row=>({id:row.memberId,personId:null,name:row.name,gender:row.gender,phone:row.phone,document:{action:'CLEAR' as const}}))]});await db.updateTable('reservation_draft').set({version:importedDraft.version,payload_encrypted:asJson(f.app.runtime.personalData!.drafts.encrypt(payload,{draftId:context.draft.id,actorId:staff.front}))}).where('id','=',context.draft.id).execute();await db.updateTable('team_roster_import_batch').set({state:'IMPORTED',version:preview.version+1,imported_at:new Date(),imported_draft_version:importedDraft.version,imported_response:asJson(oldBody)}).where('id','=',batchId).execute();});const batch=await f.app.runtime.db.selectFrom('team_roster_import_batch').selectAll().where('id','=',batchId).executeTakeFirstOrThrow();
  expect(ProtectedTeamRosterImportPayloadSchema.parse(f.app.runtime.personalData!.imports.decrypt(batch.payload_encrypted as unknown as EncryptedRosterImportPayload,{batchId,actorId:staff.front,draftId:context.draft.id})).rows[0]!.name).toBe('合成旧导入姓名');
  const saved=await receipt(`reservation.team-import.committed:${batchId}`,input,asJson(oldBody));const result=route==='receipt'?await f.read('/reservation-operations/'+saved.key):await f.write(`/team-roster-imports/${batchId}/commit`,input,f.front,'POST',route==='new-key'?randomUUID():saved.key);
  expect(result.statusCode,result.body).toBe(400);expect(result.body).not.toContain(context.number);await assertUnchanged(saved);expect(await f.app.runtime.db.selectFrom('team_roster_import_batch').selectAll().where('id','=',batchId).executeTakeFirstOrThrow()).toEqual(batch);
 });
 it('edit draft creation rechecks a current document absent from the historical roster snapshot before any draft is saved',async()=>{
  const context=await linked(),made=await f.create({...context.payload,source:'FRONT_DESK'}),id=randomUUID(),key=randomUUID();await f.app.runtime.db.updateTable('reservation').set({remarks:'旧订单备注 '+context.number,referrer:'旧推荐人 '+context.number}).where('id','=',made.id).execute();
  expect((await f.app.runtime.db.selectFrom('reservation_member').select('document_type_snapshot').where('reservation_id','=',made.id).executeTakeFirstOrThrow()).document_type_snapshot).toBeNull();
  const result=await f.write(`/reservations/${made.id}/draft`,{draftId:id,expectedVersion:made.version},f.front,'POST',key);expect(result.statusCode,result.body).toBe(400);expect(result.body).not.toContain(context.number);expect(await f.app.runtime.db.selectFrom('reservation_draft').select('id').where('id','=',id).execute()).toEqual([]);expect((await f.read('/reservation-operations/'+key)).body).not.toContain(context.number);
 });
 it('ordinary safe draft receipts keep literal names and metadata unchanged',async()=>{
  const context=await linked(),input=SaveReservationDraftSchema.parse({expectedVersion:0,payload:context.payload}),body=asJson({draft:context.draft}),saved=await receipt(`reservation.draft.saved:${context.draft.id}`,input,body);
  const read=await f.read('/reservation-operations/'+saved.key);expect(read.statusCode).toBe(200);expect(read.json<{body:JsonValue}>().body).toEqual(body);const replay=await f.write('/reservation-drafts/'+context.draft.id,input,f.front,'PUT',saved.key);expect(replay.statusCode).toBe(200);expect(DraftResponseSchema.parse(replay.json()).draft.payload.members[0]!.name).toBe('合成保留姓名ABC123');expect(replay.json()).toEqual(body);await assertUnchanged(saved);
 });
});
