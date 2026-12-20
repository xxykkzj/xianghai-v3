import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { beforeAll,afterAll,describe,it,expect,vi } from 'vitest';
import { teamFixture } from './team-test-fixtures.js';
import { BlacklistEntryResponseSchema,BlacklistImportResponseSchema } from '@hms/contracts';
let f:Awaited<ReturnType<typeof teamFixture>>;
beforeAll(async()=>{f=await teamFixture();});afterAll(async()=>{await f?.app.close();});
const input=(name=`合成黑名单${randomUUID().slice(0,8)}`)=>({name,dharmaName:null,phone:null,reason:'合成逐人核对',document:{action:'CLEAR' as const}});
async function workbook(rows:unknown[][]){const w=new ExcelJS.Workbook(),s=w.addWorksheet('黑名单');s.addRow(['姓名','法名','证件类型','证件号','电话','原因']);rows.forEach(r=>s.addRow(r));return Buffer.from(await w.xlsx.writeBuffer()).toString('base64');}
describe('PPL-02 IDC-02 IDC-04 blacklist administrator management',()=>{
 it('PPL-02 IAM-02 creates once, masks documents and preserves soft archive history',async()=>{
  const value={...input(),document:{action:'SET',type:'PASSPORT',number:'SYNTHETIC000051'}};const key=randomUUID();
  const responses=await Promise.all([f.write('/blacklist-entries',value,f.admin,'POST',key),f.write('/blacklist-entries',value,f.admin,'POST',key)]);
  expect(responses.map(r=>r.statusCode)).toEqual([201,201]);expect(responses[0]!.json()).toEqual(responses[1]!.json());
  const e=BlacklistEntryResponseSchema.parse((await f.read(`/blacklist-entries/${responses[0]!.json<{entry:{id:string}}>().entry.id}`,f.admin)).json()).entry;expect(e.document.protected).toBe(true);expect(responses[0]!.body).not.toContain(value.document.number);
  const saved=await f.app.runtime.db.selectFrom('blacklist_entry').selectAll().where('id','=',e.id).executeTakeFirstOrThrow();expect(JSON.stringify(saved)).not.toContain(value.document.number);expect(saved.number_hmac).toHaveLength(43);
  const updated=await f.write(`/blacklist-entries/${e.id}`,{...input(e.name),expectedVersion:e.version,active:false,document:{action:'KEEP'}},f.admin,'PUT');expect(updated.statusCode,updated.body).toBe(200);expect((await f.read(`/blacklist-entries/${e.id}`,f.admin)).json()).toMatchObject({entry:{id:e.id,version:e.version+1,active:false,document:e.document}});
  expect((await f.write(`/blacklist-entries/${e.id}`,{...input(e.name),expectedVersion:e.version,active:true},f.admin,'PUT')).statusCode).toBe(409);
  expect((await f.read(`/blacklist-operations/${key}`,f.admin)).json()).toMatchObject({state:'COMPLETED',status:201});
  const audit=await f.app.runtime.db.selectFrom('audit_event').select('before_after').where('entity_id','=',e.id).execute();expect(JSON.stringify(audit)).not.toContain(value.document.number);expect(JSON.stringify(audit)).not.toContain(value.name);
 });
 it('PPL-02 IAM-02 rejects FRONT_DESK and HOUSEKEEPING management and template access',async()=>{
  for(const actor of [f.front,f.cleaner]){
   expect((await f.write('/blacklist-entries',input(),actor)).statusCode).toBe(403);
   expect((await f.read('/blacklist-entries',actor)).statusCode).toBe(403);
   expect((await f.read('/blacklist-template.xlsx',actor)).statusCode).toBe(403);
  }
 });
 it('PPL-02 IDC-02 IDC-04 real XLSX masked preview, encrypted reload and atomic duplicate commit',async()=>{
  const batchId=randomUUID(),number='SYNTHETIC000061',contentBase64=await workbook([['合成导入甲','','PASSPORT',number,'','合成原因'],['合成导入乙','','','','','合成原因']]);
  const p=await f.write(`/blacklist-imports/${batchId}`,{filename:'合成.xlsx',contentBase64},f.admin,'PUT');expect(p.statusCode,p.body).toBe(200);const view=BlacklistImportResponseSchema.parse((await f.read(`/blacklist-imports/${batchId}`,f.admin)).json());expect(view.batch.errors).toEqual([]);expect(view.batch.rows).toHaveLength(2);expect(p.body).not.toContain(number);
  const batch=await f.app.runtime.db.selectFrom('blacklist_import_batch').selectAll().where('id','=',batchId).executeTakeFirstOrThrow();expect(JSON.stringify(batch)).not.toContain(number);expect(JSON.stringify(batch)).not.toContain('合成导入甲');expect(JSON.stringify(batch)).not.toContain(contentBase64);
  expect((await f.read(`/blacklist-imports/${batchId}`,f.admin)).json()).toEqual(view);
  const result=await Promise.all([f.write(`/blacklist-imports/${batchId}/commit`,{expectedVersion:1},f.admin),f.write(`/blacklist-imports/${batchId}/commit`,{expectedVersion:1},f.admin)]);expect(result.map(r=>r.statusCode)).toEqual([200,200]);expect(result[0]!.json()).toEqual(result[1]!.json());
  const committed=BlacklistImportResponseSchema.parse((await f.read(`/blacklist-imports/${batchId}`,f.admin)).json());expect(committed.batch.entryIds).toHaveLength(2);expect(committed.batch.state).toBe('IMPORTED');
  expect(await f.app.runtime.db.selectFrom('blacklist_entry').select('id').where('id','in',committed.batch.entryIds).execute()).toHaveLength(2);
 });
 it('PPL-02 IDC-02 IDC-05 invalid workbook keeps safe row errors and imports no partial records',async()=>{
  const id=randomUUID();const contentBase64=await workbook([['合成合法','','','','','合成原因'],['合成无效','','CN_ID','123456789012345678','','']]);
  const p=await f.write(`/blacklist-imports/${id}`,{filename:'合成.xlsx',contentBase64},f.admin,'PUT');expect(p.statusCode,p.body).toBe(200);const view=BlacklistImportResponseSchema.parse((await f.read(`/blacklist-imports/${id}`,f.admin)).json());expect(view.batch.errors).toEqual(expect.arrayContaining([expect.objectContaining({rowNumber:3,column:'证件号'})]));expect(p.body).not.toContain('123456789012345678');
  const committed=await f.write(`/blacklist-imports/${id}/commit`,{expectedVersion:1},f.admin);expect(committed.statusCode,committed.body).toBe(400);expect((await f.read(`/blacklist-imports/${id}`,f.admin)).json()).toMatchObject({batch:{state:'PREVIEW',entryIds:[]}});
 });
 it('PPL-02 IAM-02 own safe receipts and batches recheck permission after role revocation',async()=>{
  const staffId='00000000-0000-4000-8000-000000000004';const old=await f.app.runtime.db.selectFrom('staff_role').select('role').where('staff_id','=',staffId).execute();
  const staff=await f.app.runtime.db.selectFrom('staff').select('status').where('id','=',staffId).executeTakeFirstOrThrow();
  const access=(roles:('ADMIN'|'FRONT_DESK'|'HOUSEKEEPING')[],enabled=true)=>f.write(`/staff/${staffId}/access`,{enabled,roles},f.admin,'PUT');
  expect((await access(['ADMIN'])).statusCode).toBe(200);
  try{const actor=await f.login(staffId),id=randomUUID(),key=randomUUID(),contentBase64=await workbook([['合成独立管理员','','','','','合成原因']]);
   const result=await f.write(`/blacklist-imports/${id}`,{filename:'合成.xlsx',contentBase64},actor,'PUT',key);expect(result.statusCode,result.body).toBe(200);expect(Object.keys(result.json<{batch:object}>().batch).sort()).toEqual(['id','state','version']);
   const receipt=await f.read(`/blacklist-operations/${key}`,actor);expect(receipt.json()).toMatchObject({state:'COMPLETED',body:{batch:{id,version:1,state:'PREVIEW'}}});expect(receipt.body).not.toContain('合成独立管理员');
   expect((await f.read(`/blacklist-operations/${key}`,f.admin)).json()).toEqual({state:'NOT_FOUND'});expect((await f.read(`/blacklist-imports/${id}`,f.admin)).statusCode).toBe(404);expect((await f.write(`/blacklist-imports/${id}/commit`,{expectedVersion:1},f.admin)).statusCode).toBe(404);
   expect((await access(['FRONT_DESK'])).statusCode).toBe(200);expect((await f.read(`/blacklist-operations/${key}`,actor)).statusCode).toBe(403);expect((await f.read(`/blacklist-imports/${id}`,actor)).statusCode).toBe(403);expect((await f.write(`/blacklist-imports/${id}/commit`,{expectedVersion:1},actor)).statusCode).toBe(403);
  }finally{expect((await access(old.map(r=>r.role),staff.status==='ACTIVE')).statusCode).toBe(200);}
 });
 it('PPL-02 expired previews do not commit and imported content cannot be silently imported again',async()=>{
  const id=randomUUID(),contentBase64=await workbook([['合成过期'+randomUUID().slice(0,6),'','','','','合成原因']]);const p=await f.write(`/blacklist-imports/${id}`,{filename:'合成.xlsx',contentBase64},f.admin,'PUT');expect(p.statusCode,p.body).toBe(200);
  await f.app.runtime.db.updateTable('blacklist_import_batch').set({created_at:new Date(Date.now()-7200000),expires_at:new Date(Date.now()-3600000)}).where('id','=',id).execute();
  expect((await f.read(`/blacklist-imports/${id}`,f.admin)).json()).toMatchObject({batch:{state:'EXPIRED'}});const expired=await f.write(`/blacklist-imports/${id}/commit`,{expectedVersion:1},f.admin);expect(expired.statusCode,expired.body).toBe(409);expect(expired.json()).toMatchObject({code:'IMPORT_EXPIRED'});
  const fresh=randomUUID();expect((await f.write(`/blacklist-imports/${fresh}`,{filename:'合成.xlsx',contentBase64},f.admin,'PUT')).statusCode).toBe(200);expect((await f.write(`/blacklist-imports/${fresh}/commit`,{expectedVersion:1},f.admin)).statusCode).toBe(200);expect((await f.write(`/blacklist-imports/${randomUUID()}`,{filename:'合成.xlsx',contentBase64},f.admin,'PUT')).json()).toMatchObject({code:'IMPORT_DUPLICATE_BATCH',details:{batchId:fresh}});
 });
 it('PPL-02 legacy HMAC-only entries remain uninterpreted on KEEP and search uses a request body',async()=>{
  const id=randomUUID(),name='合成历史'+randomUUID().slice(0,6);await f.app.runtime.db.insertInto('blacklist_entry').values({id,name,number_hmac:'h'.repeat(43),reason:'合成旧资料'}).execute();const before=BlacklistEntryResponseSchema.parse((await f.read(`/blacklist-entries/${id}`,f.admin)).json()).entry;expect(before.hasLegacyDocument).toBe(true);expect(before.document.protected).toBe(false);
  const result=await f.write(`/blacklist-entries/${id}`,{...input(name),document:{action:'KEEP'},expectedVersion:1,active:true},f.admin,'PUT');expect(result.statusCode,result.body).toBe(200);const row=await f.app.runtime.db.selectFrom('blacklist_entry').selectAll().where('id','=',id).executeTakeFirstOrThrow();expect(row.number_hmac).toBe('h'.repeat(43));expect(row.document_type).toBeNull();expect(row.number_encrypted).toBeNull();expect(row.document_masked).toBeNull();
  const found=await f.write('/blacklist-entries/search',{search:name,active:'true'},f.admin);expect(found.statusCode,found.body).toBe(200);expect(found.json()).toMatchObject({entries:[{id}]});expect((await f.read(`/blacklist-entries?search=${encodeURIComponent(name)}`,f.admin)).statusCode).toBe(400);
 });

 it('IDC-04 known passport text is rejected for SET and existing KEEP/CLEAR without echo or partial updates',async()=>{
  const number='ABCD8765',bad=await f.write('/blacklist-entries',{...input('合成ab-cd 8765'),document:{action:'SET',type:'PASSPORT',number}},f.admin);expect(bad.statusCode,bad.body).toBe(400);expect(bad.json()).toMatchObject({code:'VALIDATION_ERROR',details:{fields:[{field:'name'}]}});expect(bad.body.toUpperCase()).not.toContain(number);
  const value={...input(),document:{action:'SET',type:'PASSPORT',number}},created=await f.write('/blacklist-entries',value,f.admin);expect(created.statusCode,created.body).toBe(201);const id=created.json<{entry:{id:string}}>().entry.id;
  for(const action of ['KEEP','CLEAR'] as const){const changed=await f.write(`/blacklist-entries/${id}`,{...input(value.name),dharmaName:'合成 A-B C D 8 7 6 5',reason:'合成abcd8765',expectedVersion:1,active:true,document:{action}},f.admin,'PUT');expect(changed.statusCode,changed.body).toBe(400);expect(changed.json()).toMatchObject({code:'VALIDATION_ERROR'});expect(changed.body.toUpperCase()).not.toContain(number);}
  const replacement=await f.write(`/blacklist-entries/${id}`,{...input(value.name),reason:'合成旧号abcd8765',expectedVersion:1,active:true,document:{action:'SET',type:'PASSPORT',number:'WXYZ4321'}},f.admin,'PUT');expect(replacement.statusCode,replacement.body).toBe(400);
  const unchanged=BlacklistEntryResponseSchema.parse((await f.read(`/blacklist-entries/${id}`,f.admin)).json()).entry;expect(unchanged.version).toBe(1);expect(unchanged.document.protected).toBe(true);
 });
 it('IDC-04 import rejects a known passport copied into another row text before preview or commit',async()=>{
  const id=randomUUID(),contentBase64=await workbook([['合成提供证件','','PASSPORT','WXYZ8765','','合成原因'],['合成另一行','','','','','说明w-x y z 8 7 6 5']]);const result=await f.write(`/blacklist-imports/${id}`,{filename:'合成.xlsx',contentBase64},f.admin,'PUT');expect(result.statusCode,result.body).toBe(200);
  const read=await f.read(`/blacklist-imports/${id}`,f.admin);expect(read.statusCode,read.body).toBe(200);const view=BlacklistImportResponseSchema.parse(read.json());expect(view.batch.errors).toEqual([expect.objectContaining({rowNumber:3,column:'原因',code:'IDENTITY_IN_TEXT'})]);expect(view.batch.rows[1]!.reason).toBe('');expect(read.body).not.toContain('w-x y z 8 7 6 5');expect((await f.write(`/blacklist-imports/${id}/commit`,{expectedVersion:1},f.admin)).statusCode).toBe(400);
 });

 it('IDC-02 PPL-02 transient decryption failure leaves no durable receipt and the same key can recover once',async()=>{
  const created=await f.write('/blacklist-entries',{...input(),document:{action:'SET',type:'PASSPORT',number:'RECOVER'+randomUUID().replaceAll('-','').slice(0,12).toUpperCase()}},f.admin);expect(created.statusCode,created.body).toBe(201);
  const id=created.json<{entry:{id:string}}>().entry.id,key=randomUUID(),value={...input(),expectedVersion:1,active:true,document:{action:'KEEP'}};
  const decrypt=vi.spyOn(f.app.runtime.personalData!.identity,'decrypt').mockImplementation(()=>{throw new Error('SYNTHETIC_KEY_TEMPORARILY_UNAVAILABLE');});
  try{const failed=await f.write(`/blacklist-entries/${id}`,value,f.admin,'PUT',key);expect(failed.statusCode,failed.body).toBe(503);expect(failed.json()).toMatchObject({code:'PERSONAL_DATA_UNAVAILABLE'});expect((await f.read(`/blacklist-operations/${key}`,f.admin)).json()).toEqual({state:'NOT_FOUND'});}
  finally{decrypt.mockRestore();}
  const recovered=await f.write(`/blacklist-entries/${id}`,value,f.admin,'PUT',key);expect(recovered.statusCode,recovered.body).toBe(200);expect(recovered.json()).toMatchObject({entry:{id,version:2}});
  expect((await f.write(`/blacklist-entries/${id}`,value,f.admin,'PUT',key)).json()).toEqual(recovered.json());
  expect(await f.app.runtime.db.selectFrom('audit_event').select('id').where('entity_id','=',id).where('action','=','blacklist.updated').execute()).toHaveLength(1);
 });
});
