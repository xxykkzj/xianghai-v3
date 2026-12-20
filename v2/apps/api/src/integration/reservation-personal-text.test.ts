import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { asJson } from '../inventory-common.js';
import { staff } from './team-test-fixtures.js';
import { ReservationDraftInputSchema, DraftResponseSchema, TeamRosterImportPreviewResponseSchema } from '@hms/contracts';
import { resolveProtectedDraft } from '@hms/domain/server';
import { teamFixture, teamPayload } from './team-test-fixtures.js';
import { createApprovalReservation } from '../reservation-orders.js';
let f:Awaited<ReturnType<typeof teamFixture>>;
beforeAll(async()=>{f=await teamFixture();});afterAll(async()=>{await f?.app.close();});
const identity=()=> 'SYNTHDOC'+randomUUID().replaceAll('-','').slice(0,10).toUpperCase();
it('IDC-04 M9-IR-2 copied passport in draft remarks is rejected without a draft or raw receipt',async()=>{
 const number=identity(),id=randomUUID(),key=randomUUID(),payload=ReservationDraftInputSchema.parse({...teamPayload(1,'PERSON'),source:'FRONT_DESK',remarks:'核对 '+number});
 payload.members[0]!.document={action:'SET',type:'PASSPORT',number};
 const r=await f.write('/reservation-drafts/'+id,{expectedVersion:0,payload},f.front,'PUT',key);
 expect(r.statusCode,r.body).toBe(400);expect(r.body).not.toContain(number);
 expect(await f.app.runtime.db.selectFrom('reservation_draft').select('id').where('id','=',id).execute()).toHaveLength(0);
 const receipt=await f.read('/reservation-operations/'+key);expect(receipt.body).not.toContain(number);
});
it('IDC-04 M9-IR-2 known current identity is protected even when an owned person uses CLEAR in a new draft',async()=>{
 const number=identity(),made=await f.write('/people',{name:'合成当前客档',gender:'MALE',phone:null,preferences:[],remarks:'',document:{type:'PASSPORT',number}});
 expect(made.statusCode,made.body).toBe(201);const personId=made.json<{personId:string}>().personId;
 const id=randomUUID(),payload=ReservationDraftInputSchema.parse({...teamPayload(1,'PERSON'),source:'FRONT_DESK',remarks:'核对 '+number,members:[{id:randomUUID(),personId,name:'合成名单',gender:'MALE',phone:null,document:{action:'CLEAR'}}]});
 const r=await f.write('/reservation-drafts/'+id,{expectedVersion:0,payload},f.front,'PUT');
 expect(r.statusCode,r.body).toBe(400);expect(r.body).not.toContain(number);expect(await f.app.runtime.db.selectFrom('reservation_draft').select('id').where('id','=',id).execute()).toHaveLength(0);
});
it('IDC-04 APR-03 M9-IR-2 worker common creation rejects copied passport atomically',async()=>{
 const number=identity(),input=resolveProtectedDraft(ReservationDraftInputSchema.parse({...teamPayload(1,'PERSON'),source:'DINGTALK',members:[{id:randomUUID(),personId:null,name:'合成审批姓名',gender:'MALE',phone:null,document:{action:'SET',type:'PASSPORT',number}}]}));
 input.remarks='核对 '+number;
 await expect(f.app.runtime.db.transaction().execute(db=>createApprovalReservation(db,f.app.runtime,input,{inboxId:randomUUID(),actorId:null,requestId:randomUUID()}))).rejects.toMatchObject({status:400,code:'VALIDATION_ERROR'});
 expect(await f.app.runtime.db.selectFrom('reservation').select('id').where('remarks','=',input.remarks).execute()).toHaveLength(0);
 expect(await f.app.runtime.db.selectFrom('reservation_member').select('id').where('id','=',input.members[0]!.id).execute()).toHaveLength(0);
});

function withDocument(number:string){const payload=ReservationDraftInputSchema.parse(teamPayload(1,'PERSON'));payload.members[0]!.document={action:'SET',type:'PASSPORT',number};return payload;}
async function workbook(rows:unknown[][]){const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('名单');sheet.addRow(['姓名','性别','身份证号','联系电话']);for(const row of rows)sheet.addRow(row);return Buffer.from(await book.xlsx.writeBuffer()).toString('base64');}
it('IDC-04 M9-IR-2 cross-member copied identity is a safe 400 under same-key replay and receipt lookup',async()=>{
 const number=identity(),payload=withDocument(number),id=randomUUID(),key=randomUUID();payload.members.push({id:randomUUID(),personId:null,name:'核对 '+number.toLowerCase().split('').join('-'),gender:'MALE',phone:null,document:{action:'CLEAR'}});
 const body={expectedVersion:0,payload},path='/reservation-drafts/'+id,first=await f.write(path,body,f.front,'PUT',key);expect(first.statusCode,first.body).toBe(400);expect(first.json()).toMatchObject({code:'VALIDATION_ERROR',details:{fields:expect.arrayContaining([expect.objectContaining({field:`members.${payload.members[1]!.id}.name`})])}});
 expect((await f.write(path,body,f.front,'PUT',key)).json()).toEqual(first.json());const receipt=await f.read('/reservation-operations/'+key);expect(receipt.json()).toMatchObject({state:'COMPLETED',status:400});expect(receipt.body.toUpperCase().replaceAll('-','')).not.toContain(number);
 expect(await f.app.runtime.db.selectFrom('reservation_draft').select('id').where('id','=',id).execute()).toEqual([]);
});
it('IDC-04 M9-IR-2 clearing an old draft document still rejects its number in referrer and preserves the old version',async()=>{
 const number=identity(),payload=withDocument(number),draft=await f.draft(payload);payload.members[0]!.document={action:'CLEAR'};payload.referrer='核对 '+number;
 const result=await f.write('/reservation-drafts/'+draft.id,{expectedVersion:draft.version,payload},f.front,'PUT');expect(result.statusCode,result.body).toBe(400);expect(result.body).not.toContain(number);
 const current=await f.read('/reservation-drafts/'+draft.id);expect(current.statusCode).toBe(200);expect(DraftResponseSchema.parse(current.json()).draft.version).toBe(draft.version);expect(current.body).not.toContain(number);
});
it('IDC-04 M9-IR-2 old draft reads recheck linked current identity and refuse unsafe fields without changing ciphertext',async()=>{
 const number=identity(),made=await f.write('/people',{name:'合成关联客档',gender:'MALE',phone:null,preferences:[],remarks:'',document:{type:'PASSPORT',number}},f.admin);expect(made.statusCode,made.body).toBe(201);
 const payload=resolveProtectedDraft(ReservationDraftInputSchema.parse({...teamPayload(1,'PERSON'),members:[{id:randomUUID(),personId:made.json<{personId:string}>().personId,name:'合成关联名单',gender:'MALE',phone:null,document:{action:'CLEAR'}}]}));payload.remarks='旧草稿核对 '+number;
 const id=randomUUID(),envelope=asJson(f.app.runtime.personalData!.drafts.encrypt(payload,{draftId:id,actorId:staff.front}));await f.app.runtime.db.insertInto('reservation_draft').values({id,actor_id:staff.front,payload_encrypted:envelope}).execute();
 const read=await f.read('/reservation-drafts/'+id);expect(read.statusCode,read.body).toBe(400);expect(read.body).not.toContain(number);expect((await f.app.runtime.db.selectFrom('reservation_draft').select('payload_encrypted').where('id','=',id).executeTakeFirstOrThrow()).payload_encrypted).toEqual(envelope);
});
async function unsafeImport(known:'DRAFT'|'CURRENT_PERSON'){
 const number=identity(),payload=withDocument(number);
 if(known==='CURRENT_PERSON'){const person=await f.write('/people',{name:'合成导入客档',gender:'MALE',phone:null,preferences:[],remarks:'',document:{type:'PASSPORT',number}},f.admin);expect(person.statusCode).toBe(201);payload.members[0]!.personId=person.json<{personId:string}>().personId;payload.members[0]!.document={action:'CLEAR'};}
 const draft=await f.draft(payload),batchId=randomUUID(),key=randomUUID(),body={draftId:draft.id,expectedDraftVersion:draft.version,filename:'合成跨行.xlsx',contentBase64:await workbook([['合成正常','男','',''],['核对 '+number,'女','','']])};
 const result=await f.write('/team-roster-imports/'+batchId,body,f.front,'PUT',key);expect(result.statusCode,result.body).toBe(200);const view=TeamRosterImportPreviewResponseSchema.parse(result.json());expect(view.canCommit).toBe(false);expect(view.rows[1]!.name).toBe('');expect(view.errors).toEqual(expect.arrayContaining([expect.objectContaining({rowNumber:3,column:'姓名',code:'IDENTITY_IN_TEXT'})]));
 expect(result.body).not.toContain(number);expect((await f.write('/team-roster-imports/'+batchId,body,f.front,'PUT',key)).json()).toEqual(result.json());expect((await f.read('/team-roster-imports/'+batchId)).body).not.toContain(number);expect((await f.read('/reservation-operations/'+key)).body).not.toContain(number);
 const commitKey=randomUUID(),commitBody={expectedBatchVersion:view.version,expectedDraftVersion:draft.version},commit=await f.write(`/team-roster-imports/${batchId}/commit`,commitBody,f.front,'POST',commitKey);expect(commit.statusCode,commit.body).toBe(400);expect(commit.body).not.toContain(number);expect((await f.write(`/team-roster-imports/${batchId}/commit`,commitBody,f.front,'POST',commitKey)).json()).toEqual(commit.json());
 expect(DraftResponseSchema.parse((await f.read('/reservation-drafts/'+draft.id)).json()).draft.payload.members).toHaveLength(1);
 const storage=await f.app.runtime.db.selectFrom('team_roster_import_batch').selectAll().where('id','=',batchId).executeTakeFirstOrThrow();expect(JSON.stringify(storage)).not.toContain(number);
 if(known==='DRAFT'){
  payload.members[0]!.document={action:'CLEAR'};const cleared=await f.write('/reservation-drafts/'+draft.id,{expectedVersion:draft.version,payload},f.front,'PUT');expect(cleared.statusCode,cleared.body).toBe(200);
  const history=await f.read('/team-roster-imports/'+batchId);expect(history.statusCode,history.body).toBe(200);expect(history.body).not.toContain(number);expect(TeamRosterImportPreviewResponseSchema.parse(history.json()).rows[1]!.name).toBe('');
 }
}
it('IDC-04 TEAM-02 M9-IR-2 imported cross-row name cannot expose another old draft member passport',()=>unsafeImport('DRAFT'));
it('IDC-04 TEAM-02 M9-IR-2 imported name cannot expose a linked current passport behind a CLEAR document',()=>unsafeImport('CURRENT_PERSON'));
it('IDC-04 TEAM-02 IDC-05 M9-IR-2 invalid raw document column is still known for cross-row text protection',async()=>{
 const number=identity(),draft=await f.draft(teamPayload()),batchId=randomUUID(),body={draftId:draft.id,expectedDraftVersion:draft.version,filename:'合成错列.xlsx',contentBase64:await workbook([['合成证件待核','男',number,''],['核对 '+number,'女','','']])};
 const result=await f.write('/team-roster-imports/'+batchId,body,f.front,'PUT');expect(result.statusCode,result.body).toBe(200);const view=TeamRosterImportPreviewResponseSchema.parse(result.json());expect(view.canCommit).toBe(false);expect(view.rows[1]!.name).toBe('');expect(view.errors).toEqual(expect.arrayContaining([expect.objectContaining({rowNumber:2,column:'身份证号',code:'IDENTITY_INVALID'}),expect.objectContaining({rowNumber:3,column:'姓名',code:'IDENTITY_IN_TEXT'})]));expect(result.body).not.toContain(number);expect((await f.read('/team-roster-imports/'+batchId)).body).not.toContain(number);
});
