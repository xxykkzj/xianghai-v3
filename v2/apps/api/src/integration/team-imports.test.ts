import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { beforeAll,afterAll,describe,it,expect,vi } from 'vitest';
import { DraftResponseSchema,TeamRosterImportPreviewResponseSchema,TeamRosterImportCommitResponseSchema,OperationReceiptSchema,ReservationResponseSchema } from '@hms/contracts';
import { teamFixture,teamPayload } from './team-test-fixtures.js';
let f:Awaited<ReturnType<typeof teamFixture>>;
beforeAll(async()=>{f=await teamFixture();});afterAll(async()=>{await f?.app.close();});
async function workbook(rows:unknown[][]){const w=new ExcelJS.Workbook(),s=w.addWorksheet('名单');s.addRow(['姓名','性别','身份证号','联系电话']);rows.forEach(r=>s.addRow(r));return Buffer.from(await w.xlsx.writeBuffer()).toString('base64');}
function cnId(i:number){const body=`99010120000101${String(i).padStart(3,'0')}`;const weights=[7,9,10,5,8,4,2,1,6,3,7,9,10,5,8,4,2];const code='10X98765432'[weights.reduce((sum,n,index)=>sum+n*Number(body[index]),0)%11]!;return body+code;}
async function preview(rows:unknown[][],existingDraft?:Awaited<ReturnType<typeof f.draft>>,batchId=randomUUID(),key=randomUUID()){const draft=existingDraft??await f.draft(teamPayload());const contentBase64=await workbook(rows);const response=await f.write(`/team-roster-imports/${batchId}`,{draftId:draft.id,expectedDraftVersion:draft.version,filename:'合成名单.xlsx',contentBase64},f.front,'PUT',key);return {response,draft,batchId,key,contentBase64};}
describe('TEAM-02 TEAM-08 protected roster import on real PostgreSQL',()=>{
 it('TEAM-02 IDC-02 IDC-04: actual XLSX preflight masks identity; whole-batch commit appends once and lost receipts recover safely',async()=>{
  const doc=cnId(111),p=await preview([['合成导入甲','男',doc,''],['合成导入乙','女','','']]);expect(p.response.statusCode,p.response.body).toBe(200);const view=TeamRosterImportPreviewResponseSchema.parse(p.response.json());expect(view.counts).toMatchObject({totalRows:2,validRows:2,male:1,female:1});expect(view.canCommit).toBe(true);expect(p.response.body).not.toContain(doc);
  const stored=await f.app.runtime.db.selectFrom('team_roster_import_batch').selectAll().where('id','=',p.batchId).executeTakeFirstOrThrow();expect(JSON.stringify(stored)).not.toContain(doc);expect(JSON.stringify(stored)).not.toContain('合成导入甲');expect(JSON.stringify(stored)).not.toContain(p.contentBase64);
  const key=randomUUID(),input={expectedBatchVersion:view.version,expectedDraftVersion:p.draft.version};const commits=await Promise.all([f.write(`/team-roster-imports/${p.batchId}/commit`,input,f.front,'POST',key),f.write(`/team-roster-imports/${p.batchId}/commit`,input,f.front,'POST',key)]);expect(commits.map(r=>r.statusCode)).toEqual([200,200]);expect(commits[0]!.json()).toEqual(commits[1]!.json());
  const result=TeamRosterImportCommitResponseSchema.parse(commits[0]!.json());expect(result.draft.payload.members).toHaveLength(2);expect(result.importedMemberIds).toHaveLength(2);
  const receipt=OperationReceiptSchema.parse((await f.read(`/reservation-operations/${key}`)).json());expect(receipt).toMatchObject({state:'COMPLETED',status:200,body:result});expect(JSON.stringify(receipt)).not.toContain(doc);
  expect((await f.write(`/team-roster-imports/${p.batchId}/commit`,input)).json()).toEqual(result);
  const duplicate=await f.write(`/team-roster-imports/${randomUUID()}`,{draftId:p.draft.id,expectedDraftVersion:result.draft.version,filename:'再传.xlsx',contentBase64:p.contentBase64},f.front,'PUT');expect(duplicate.json()).toMatchObject({code:'IMPORT_DUPLICATE_BATCH',details:{batchId:p.batchId}});
 });
 it('TEAM-02: invalid rows and duplicate certificates retain row references, refuse the entire batch and never echo malformed documents',async()=>{
  const doc=cnId(222),p=await preview([['合成重复','男',doc,''],['合成重复','男',doc,''],['合成坏行','无效性别','123456789012345678','']]);expect(p.response.statusCode,p.response.body).toBe(200);const view=TeamRosterImportPreviewResponseSchema.parse(p.response.json());expect(view.canCommit).toBe(false);expect(view.rows).toHaveLength(3);expect(view.errors.map(e=>e.rowNumber)).toEqual(expect.arrayContaining([2,3,4]));expect(view.errors.find(e=>e.rowNumber===2&&e.code==='DUPLICATE_DOCUMENT')?.relatedRowNumbers).toContain(3);expect(p.response.body).not.toContain('123456789012345678');
  expect(view.errors.filter(e=>e.rowNumber===2&&e.code==='DUPLICATE_DOCUMENT')).toHaveLength(1);
  const refreshed=await f.read(`/team-roster-imports/${p.batchId}`);expect(refreshed.statusCode,refreshed.body).toBe(200);expect(TeamRosterImportPreviewResponseSchema.parse(refreshed.json()).errors).toEqual(view.errors);
  const r=await f.write(`/team-roster-imports/${p.batchId}/commit`,{expectedBatchVersion:1,expectedDraftVersion:p.draft.version});expect(r.statusCode,r.body).toBe(400);expect((await f.read(`/reservation-drafts/${p.draft.id}`)).json()).toMatchObject({draft:{version:p.draft.version,payload:{members:[]}}});
 });
 it('TEAM-02 PPL-03: same name/phone stay separate; blacklisted row is flagged individually and creation retains everyone',async()=>{
  const name=`合成黑名单${randomUUID().slice(0,6)}`;await f.app.runtime.db.insertInto('blacklist_entry').values({id:randomUUID(),name,phone:'0000000000',reason:'合成导入名单核对'}).execute();
  const p=await preview([[name,'男','','0000000000'],['合成同名','男','','0000000000'],['合成同名','女','','0000000000']]);expect(p.response.statusCode,p.response.body).toBe(200);const v=TeamRosterImportPreviewResponseSchema.parse(p.response.json());expect(v.canCommit).toBe(true);expect(v.warnings.filter(w=>w.kind==='BLACKLIST_EXACT').map(w=>w.rowNumber)).toEqual([2]);
  const committed=await f.write(`/team-roster-imports/${p.batchId}/commit`,{expectedBatchVersion:1,expectedDraftVersion:p.draft.version});expect(committed.statusCode,committed.body).toBe(200);const d=TeamRosterImportCommitResponseSchema.parse(committed.json()).draft;
  const created=await f.write('/reservations',{draftId:d.id,draftVersion:d.version});expect(created.statusCode,created.body).toBe(201);const r=ReservationResponseSchema.parse(created.json()).reservation;expect(r.members).toHaveLength(3);expect(new Set(r.members.map(m=>m.personId)).size).toBe(3);expect(r.members.filter(m=>m.blacklistMatches.length)).toHaveLength(1);
 });
 it('TEAM-08: 500 actual XLSX rows include identity and blacklist database checks below ten seconds and conserve all members',async()=>{
  const rows=Array.from({length:500},(_,i)=>[`合成法会${i+1}`,i%2?'女':'男',cnId(i+300),'']);
  const d=await f.draft(teamPayload()),batchId=randomUUID(),contentBase64=await workbook(rows);const start=performance.now();const response=await f.write(`/team-roster-imports/${batchId}`,{draftId:d.id,expectedDraftVersion:d.version,filename:'合成500.xlsx',contentBase64},f.front,'PUT');const elapsed=performance.now()-start;expect(response.statusCode,response.body).toBe(200);const v=TeamRosterImportPreviewResponseSchema.parse(response.json());expect(v.canCommit).toBe(true);expect(v.counts).toEqual({totalRows:500,validRows:500,errorRows:0,male:250,female:250,unknownGender:0});expect(elapsed).toBeLessThan(10000);
  const commit=await f.write(`/team-roster-imports/${batchId}/commit`,{expectedBatchVersion:1,expectedDraftVersion:d.version});expect(commit.statusCode,commit.body).toBe(200);const draft=TeamRosterImportCommitResponseSchema.parse(commit.json()).draft;expect(draft.payload.members).toHaveLength(500);
  const created=await f.write('/reservations',{draftId:draft.id,draftVersion:draft.version});expect(created.statusCode,created.body).toBe(201);expect(ReservationResponseSchema.parse(created.json()).reservation.members).toHaveLength(500);
  console.info(`TEAM-08 synthetic 500-row full preflight: ${elapsed.toFixed(1)} ms`);
 });
 it('TEAM-02 IAM-02 INV-L: another actor and housekeeping cannot inspect or consume a batch',async()=>{
  const p=await preview([['合成权限','男','','']]);expect(p.response.statusCode,p.response.body).toBe(200);
  expect((await f.read(`/team-roster-imports/${p.batchId}`,f.admin)).statusCode).toBe(404);expect((await f.read(`/team-roster-imports/${p.batchId}`,f.cleaner)).statusCode).toBe(403);
  expect((await f.write(`/team-roster-imports/${p.batchId}/commit`,{expectedBatchVersion:1,expectedDraftVersion:p.draft.version},f.admin)).statusCode).toBe(404);
 });
 it('TEAM-02 RES-07: consumed creation drafts reject new uploads and pre-existing uncommitted imports; owned edit drafts remain usable',async()=>{
  const p=await preview([['合成待提交','男','','']]);expect(p.response.statusCode,p.response.body).toBe(200);
  const created=await f.write('/reservations',{draftId:p.draft.id,draftVersion:p.draft.version});expect(created.statusCode,created.body).toBe(201);const reservation=ReservationResponseSchema.parse(created.json()).reservation;
  const input={draftId:p.draft.id,expectedDraftVersion:p.draft.version,filename:'合成名单.xlsx',contentBase64:await workbook([['合成创建后误传','女','','']])};
  const blocked=await f.write(`/team-roster-imports/${randomUUID()}`,input,f.front,'PUT');expect(blocked.statusCode,blocked.body).toBe(409);expect(blocked.json()).toMatchObject({code:'RESERVATION_STATE_CONFLICT'});
  const consumedView=await f.read(`/team-roster-imports/${p.batchId}`);expect(consumedView.statusCode,consumedView.body).toBe(200);expect(consumedView.json()).toMatchObject({canCommit:false});
  const commit=await f.write(`/team-roster-imports/${p.batchId}/commit`,{expectedBatchVersion:1,expectedDraftVersion:p.draft.version});expect(commit.statusCode,commit.body).toBe(409);
  expect(ReservationResponseSchema.parse((await f.read(`/reservations/${reservation.id}`)).json()).reservation.members).toEqual([]);
  const edit=await f.write(`/reservations/${reservation.id}/draft`,{expectedVersion:reservation.version,draftId:randomUUID()});expect(edit.statusCode,edit.body).toBe(200);const draft=DraftResponseSchema.parse(edit.json()).draft;
  const accepted=await f.write(`/team-roster-imports/${randomUUID()}`,{...input,draftId:draft.id,expectedDraftVersion:draft.version},f.front,'PUT');expect(accepted.statusCode,accepted.body).toBe(200);
 });
 it('TEAM-02 RES-07: stale and expired batches reject commit while re-saving a draft permits fresh preflight of the same file',async()=>{
  const p=await preview([['合成过期重验','男','','']]);expect(p.response.statusCode,p.response.body).toBe(200);
  const clock=vi.spyOn(Date,'now').mockReturnValue(Date.now()+31*60000);
  try{const view=await f.read(`/team-roster-imports/${p.batchId}`);expect(view.statusCode,view.body).toBe(200);expect(view.json()).toMatchObject({canCommit:false,errors:expect.arrayContaining([expect.objectContaining({code:'IMPORT_EXPIRED'})])});
   const expired=await f.write(`/team-roster-imports/${p.batchId}/commit`,{expectedBatchVersion:1,expectedDraftVersion:p.draft.version});expect(expired.statusCode,expired.body).toBe(409);expect(expired.json()).toMatchObject({code:'IMPORT_EXPIRED'});
  }finally{clock.mockRestore();}
  const saved=await f.write(`/reservation-drafts/${p.draft.id}`,{expectedVersion:p.draft.version,payload:teamPayload()},f.front,'PUT');expect(saved.statusCode,saved.body).toBe(200);const d=DraftResponseSchema.parse(saved.json()).draft;
  const stale=await f.write(`/team-roster-imports/${p.batchId}/commit`,{expectedBatchVersion:1,expectedDraftVersion:d.version});expect(stale.statusCode,stale.body).toBe(409);expect(stale.json()).toMatchObject({code:'IMPORT_STALE'});
  const fresh=await f.write(`/team-roster-imports/${randomUUID()}`,{draftId:d.id,expectedDraftVersion:d.version,filename:'合成重新预检.xlsx',contentBase64:p.contentBase64},f.front,'PUT');expect(fresh.statusCode,fresh.body).toBe(200);expect(fresh.json()).toMatchObject({canCommit:true});
 });
 it('TEAM-02 RES-06: two different batches at one draft version commit only one whole batch',async()=>{
  const draft=await f.draft(teamPayload()),a=await preview([['合成并发甲','男','','']],draft),b=await preview([['合成并发乙','女','','']],draft);
  const responses=await Promise.all([a,b].map(p=>f.write(`/team-roster-imports/${p.batchId}/commit`,{expectedBatchVersion:1,expectedDraftVersion:draft.version})));expect(responses.map(r=>r.statusCode).sort()).toEqual([200,409]);
  const saved=DraftResponseSchema.parse((await f.read(`/reservation-drafts/${draft.id}`)).json()).draft;expect(saved.payload.members).toHaveLength(1);
  expect(await f.app.runtime.db.selectFrom('team_roster_import_batch').select('id').where('draft_id','=',draft.id).where('state','=','IMPORTED').execute()).toHaveLength(1);
 });

 it('TEAM-02 TEAM-08: 500 fully invalid rows retain cell locations alongside draft lifecycle errors without a generic server failure',async()=>{
  const draft=await f.draft(teamPayload(1)),p=await preview(Array.from({length:500},()=>[111,222,333,444]),draft);
  expect(p.response.statusCode,p.response.body).toBe(200);const view=TeamRosterImportPreviewResponseSchema.parse(p.response.json());expect(view.rows).toHaveLength(500);expect(view.counts.errorRows).toBe(500);expect(view.errors.filter(e=>e.rowNumber>0)).toHaveLength(2000);expect(view.errors.filter(e=>e.rowNumber===0).map(e=>e.code)).toEqual(['TEAM_ROSTER_LIMIT']);expect(view.canCommit).toBe(false);
  const update=await f.write(`/reservation-drafts/${draft.id}`,{expectedVersion:draft.version,payload:teamPayload(1)},f.front,'PUT');expect(update.statusCode,update.body).toBe(200);const saved=DraftResponseSchema.parse(update.json()).draft;
  const created=await f.write('/reservations',{draftId:saved.id,draftVersion:saved.version});expect(created.statusCode,created.body).toBe(201);
  const clock=vi.spyOn(Date,'now').mockReturnValue(Date.now()+31*60000);
  try{const response=await f.read(`/team-roster-imports/${p.batchId}`);expect(response.statusCode,response.body).toBe(200);const refreshed=TeamRosterImportPreviewResponseSchema.parse(response.json());expect(refreshed.rows).toHaveLength(500);expect(refreshed.errors.filter(e=>e.rowNumber>0)).toHaveLength(2000);expect(refreshed.errors.filter(e=>e.rowNumber===0).map(e=>e.code).sort()).toEqual(['IMPORT_EXPIRED','IMPORT_STALE','RESERVATION_STATE_CONFLICT','TEAM_ROSTER_LIMIT']);expect(refreshed.canCommit).toBe(false);}finally{clock.mockRestore();}
 });

 it('TEAM-02 TEAM-08: 500 repeated reliable documents remain a bounded row-linked refusal rather than exceeding encrypted payload size',async()=>{
  const doc=cnId(998),p=await preview(Array.from({length:500},(_,i)=>[`合成重复证件${i+1}`,'男',doc,'']));
  expect(p.response.statusCode,p.response.body).toBe(200);const view=TeamRosterImportPreviewResponseSchema.parse(p.response.json());expect(view.rows).toHaveLength(500);expect(view.counts.errorRows).toBe(500);expect(view.errors).toHaveLength(500);expect(view.canCommit).toBe(false);
  for(const error of view.errors){expect(error.code).toBe('DUPLICATE_DOCUMENT');expect(error.relatedRowNumbers).toHaveLength(499);expect(error.relatedMemberIds).toEqual([]);}
  expect(p.response.body).not.toContain(doc);const read=await f.read(`/team-roster-imports/${p.batchId}`);expect(read.statusCode,read.body).toBe(200);expect(TeamRosterImportPreviewResponseSchema.parse(read.json()).counts).toEqual(view.counts);
 });

});
