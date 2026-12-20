import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { PeopleOperationReceiptSchema, PersonalExportResponseSchema, PersonResponseSchema, PersonWriteResponseSchema } from '@hms/contracts';
import { teamFixture } from './team-test-fixtures.js';
let fixture:Awaited<ReturnType<typeof teamFixture>>;
beforeAll(async()=>{fixture=await teamFixture();});afterAll(async()=>{await fixture?.app.close();});
const input=(number:string|null)=>({name:'合成客档',gender:'MALE',phone:'13000000001',preferences:['清静'],remarks:'合成偏好',document:number?{type:'PASSPORT',number}:null});
async function create(number:string|null,key=randomUUID()){const r=await fixture.write('/people',input(number),fixture.front,'POST',key);expect(r.statusCode,r.body).toBe(201);return PersonWriteResponseSchema.parse(r.json());}
it('PPL-01 IDC-02 IDC-05 reliable identity reuses one person; edits and archive retain original lodging snapshots',async()=>{
 const doc='SYNTHETIC'+randomUUID().replaceAll('-','').slice(0,12).toUpperCase(),p=await create(doc),again=await create(doc);
 expect(again).toMatchObject({personId:p.personId,matchedExisting:true});expect((await create(null)).personId).not.toBe((await create(null)).personId);
 const reservation=await fixture.create({source:'FRONT_DESK',mode:'PERSON',during:{from:'2099-01-01',to:'2099-01-02'},contact:null,referrer:null,remarks:'合成历史',members:[{id:randomUUID(),personId:p.personId,name:'历史合成姓名',gender:'MALE',phone:'13000000002',document:{action:'SET',type:'PASSPORT',number:doc}}]});
 const update=await fixture.write('/people/'+p.personId,{...input(null),name:'修改合成姓名',phone:'13000000003',document:{action:'KEEP'},expectedVersion:p.version},fixture.front,'PUT');expect(update.statusCode,update.body).toBe(200);
 const current=PersonWriteResponseSchema.parse(update.json());const archive=await fixture.write('/people/'+p.personId+'/archive',{expectedVersion:current.version,reason:'合成停用'});expect(archive.statusCode,archive.body).toBe(200);
 const historical=await fixture.read('/people/'+p.personId+'/visits');expect(historical.statusCode,historical.body).toBe(200);expect(historical.json<{items:{reservationId:string;name:string;phone:string}[]}>().items).toContainEqual(expect.objectContaining({reservationId:reservation.id,name:'历史合成姓名',phone:'13000000002'}));
 const found=await fixture.read('/people/'+p.personId);expect(PersonResponseSchema.parse(found.json()).person.archivedAt).not.toBeNull();
 const blocked=await fixture.write('/people',input(doc));expect(blocked.statusCode).toBe(409);
 const restore=await fixture.write('/people/'+p.personId+'/restore',{expectedVersion:PersonWriteResponseSchema.parse(archive.json()).version,reason:'合成恢复'});expect(restore.statusCode,restore.body).toBe(200);
});
it('IDC-04 PPL-04 masked default, current-admin original read is audited, metadata-only receipt has no raw identity',async()=>{
 const doc='SYNTHETIC'+randomUUID().replaceAll('-','').slice(0,12).toUpperCase(),key=randomUUID(),p=await create(doc,key);
 const view=await fixture.read('/people/'+p.personId);expect(view.body).not.toContain(doc);
 for(const who of [fixture.front,fixture.cleaner])expect((await fixture.write('/people/'+p.personId+'/identity',{reason:'合成核对'},who)).statusCode).toBe(403);
 const full=await fixture.write('/people/'+p.personId+'/identity',{reason:'合成登记核对'},fixture.admin);expect(full.statusCode,full.body).toBe(200);expect(full.json<{document:{number:string}}>().document.number).toBe(doc);
 const receipts=await fixture.read('/people/operations/'+key);expect(PeopleOperationReceiptSchema.parse(receipts.json()).state).toBe('COMPLETED');expect(receipts.body).not.toContain(doc);expect(receipts.body).not.toContain('合成客档');
 const audits=await fixture.app.runtime.db.selectFrom('audit_event').selectAll().where('entity_id','=',p.personId).where('action','=','people.identity.viewed').execute();expect(audits).toHaveLength(1);expect(JSON.stringify(audits)).not.toContain(doc);
 const rows=await fixture.app.runtime.db.selectFrom('idempotency').select('response').where('operation','like','people.%').execute();expect(JSON.stringify(rows)).not.toContain(doc);
});
it('PPL-04 personal exports require separate authority and persist only encrypted personal snapshots',async()=>{
 const doc='SYNTHETIC'+randomUUID().replaceAll('-','').slice(0,12).toUpperCase(),p=await create(doc),body={personIds:[p.personId],includeFullDocument:true,reason:'合成授权导出'},key=randomUUID();
 expect((await fixture.write('/people/exports',body)).statusCode).toBe(403);
 const made=await fixture.write('/people/exports',body,fixture.admin,'POST',key);expect(made.statusCode,made.body).toBe(201);const receipt=PersonalExportResponseSchema.parse(made.json());expect(made.body).not.toContain(doc);
 expect((await fixture.read('/people/exports/'+key+'/file')).statusCode).toBe(403);
 const download=await fixture.read('/people/exports/'+key+'/file',fixture.admin);expect(download.statusCode,download.body).toBe(200);
 const workbook=new ExcelJS.Workbook();await workbook.xlsx.load(download.rawPayload as unknown as Parameters<typeof workbook.xlsx.load>[0]);expect(JSON.stringify(workbook.worksheets[0]!.getSheetValues())).toContain(doc);
 const stored=await fixture.app.runtime.db.selectFrom('idempotency').select('response').where('key','=',key).executeTakeFirstOrThrow();expect(JSON.stringify(stored)).not.toContain(doc);expect(JSON.stringify(stored)).not.toContain('合成客档');
 const replay=await fixture.write('/people/exports',body,fixture.admin,'POST',key);expect(replay.statusCode).toBe(201);expect(replay.json()).toEqual(receipt);
});
