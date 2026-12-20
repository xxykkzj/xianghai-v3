import { sql } from 'kysely';
import type { FastifyRequest } from 'fastify';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { DocumentTypeSchema, IdSchema, PersonalExportInputSchema, PersonalExportResponseSchema, PersonGenderSchema, type PersonalExportInput } from '@hms/contracts';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { asJson } from './inventory-common.js';
import { requirePersonalData } from './reservation-common.js';
import { authorizePeople, encryptedPersonalSchema, peopleAudit, peopleWrite } from './people-common.js';
const snapshotSchema=z.strictObject({formatVersion:z.literal(1),generatedAt:z.iso.datetime({offset:true}),includeFullDocument:z.boolean(),rows:z.array(z.strictObject({id:IdSchema,name:z.string().max(100),gender:PersonGenderSchema.nullable(),phone:z.string().max(40).nullable(),documentType:DocumentTypeSchema.nullable(),documentNumber:z.string().max(64).nullable(),preferences:z.array(z.string().max(30)).max(20),remarks:z.string().max(2000),archived:z.boolean()})).min(1).max(500)});
export type PersonalExportSnapshot=z.infer<typeof snapshotSchema>;
export async function createPersonalExport(runtime:Runtime,request:FastifyRequest,input:PersonalExportInput){
 const parsed=PersonalExportInputSchema.parse(input);
 return peopleWrite(runtime,request,'people.export',parsed,async(db,actor,key)=>{
  const services=requirePersonalData(runtime);
  if(parsed.includeFullDocument)await authorizePeople(db,request,'people.identity.read');
  const policy=await db.selectFrom('retention_policy').select('export_retention_hours').where('singleton','=',true).forShare().executeTakeFirstOrThrow();
  const people=await db.selectFrom('person').selectAll().where('id','in',parsed.personIds).orderBy('id').forShare().execute();
  if(people.length!==parsed.personIds.length)throw new ApiFailure(404,'NOT_FOUND');
  const identities=await db.selectFrom('person_identity').selectAll().where('person_id','in',people.map(row=>row.id)).orderBy('person_id').forShare().execute();
  const now=(await sql<{at:Date}>`select clock_timestamp() as at`.execute(db)).rows[0]!.at;
  const rows=people.map(person=>{const identity=identities.find(row=>row.person_id===person.id);let number=identity?.masked??null;
   if(identity&&parsed.includeFullDocument){try{number=services.identity.decrypt(encryptedPersonalSchema.parse(identity.number_encrypted),{personId:person.id,documentType:identity.doc_type});if(services.identity.fingerprint(identity.doc_type,number)!==identity.number_hmac)throw new Error('IDENTITY_INTEGRITY');}catch{throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');}}
   return{id:person.id,name:person.name,gender:person.gender,phone:person.phone,documentType:identity?.doc_type??null,documentNumber:number,preferences:person.preferences,remarks:person.remarks,archived:person.archived_at!==null};
  });
  const snapshot=snapshotSchema.parse({formatVersion:1,generatedAt:now.toISOString(),includeFullDocument:parsed.includeFullDocument,rows});
  if(Buffer.byteLength(JSON.stringify(snapshot),'utf8')>2*1024*1024)throw new ApiFailure(413,'REPORT_TOO_LARGE');
  const expires=new Date(now.getTime()+policy.export_retention_hours*3600000);
  await db.insertInto('personal_export').values({id:key,actor_id:actor,payload_encrypted:asJson(services.personalExports.encrypt(snapshot,{key,actorId:actor})),person_count:people.length,include_full_document:parsed.includeFullDocument,created_at:now,expires_at:expires}).execute();
  const receipt=PersonalExportResponseSchema.parse({key,count:people.length,includeFullDocument:parsed.includeFullDocument,generatedAt:now.toISOString(),expiresAt:expires.toISOString(),downloadUrl:`/api/people/exports/${key}/file`});
  return{status:201,body:asJson(receipt),id:key,audit:asJson({personIds:people.map(p=>p.id),count:people.length,includeFullDocument:parsed.includeFullDocument,reason:parsed.reason,expiresAt:expires.toISOString()}),notify:false};
 });
}
async function exportRow(runtime:Runtime,request:FastifyRequest,key:string,downloadAudit=false){
 return runtime.db.transaction().execute(async db=>{
  const actor=await authorizePeople(db,request,'people.export');
  const row=await db.selectFrom('personal_export').selectAll().where('id','=',key).where('actor_id','=',actor.id).forShare().executeTakeFirst();
  if(!row)throw new ApiFailure(404,'NOT_FOUND');
  if(row.include_full_document)await authorizePeople(db,request,'people.identity.read');
  const now=(await sql<{at:Date}>`select clock_timestamp() as at`.execute(db)).rows[0]!.at;
  if(row.expires_at.getTime()<=now.getTime())throw new ApiFailure(410,'PERSONAL_EXPORT_EXPIRED');
  if(downloadAudit)await peopleAudit(runtime,db,request,actor.id,'people.export.downloaded',key,{count:row.person_count,includeFullDocument:row.include_full_document});
  return row;
 });
}
export async function downloadPersonalExport(runtime:Runtime,request:FastifyRequest,key:string){
 const row=await exportRow(runtime,request,key);let snapshot:PersonalExportSnapshot;
 try{snapshot=snapshotSchema.parse(requirePersonalData(runtime).personalExports.decrypt(encryptedPersonalSchema.parse(row.payload_encrypted),{key,actorId:row.actor_id}));if(snapshot.rows.length!==row.person_count||snapshot.includeFullDocument!==row.include_full_document||snapshot.generatedAt!==row.created_at.toISOString())throw new Error('EXPORT_INTEGRITY');}
 catch{throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');}
 const buffer=await renderPersonalWorkbook(snapshot);
 // The snapshot is frozen, but authority and expiry must still hold after workbook rendering.
 await exportRow(runtime,request,key,true);
 return{buffer,filename:`hms-people-${key}.xlsx`};
}
function cellText(value:string|null){if(value===null)return '';return /^[\s\p{Cc}\p{Cf}]*[=+@-]|^[\p{Cc}\p{Cf}]/u.test(value)?`'${value}`:value;}
export async function renderPersonalWorkbook(snapshot:PersonalExportSnapshot):Promise<Buffer>{
 const workbook=new ExcelJS.Workbook();workbook.creator='香海禅寺客房系统 v2';workbook.created=new Date(snapshot.generatedAt);workbook.modified=workbook.created;
 const sheet=workbook.addWorksheet('客档');sheet.addRow(['客档ID','姓名','性别','联系电话','证件类型',snapshot.includeFullDocument?'完整证件号码':'打码证件号码','偏好','备注','状态']);
 for(const row of snapshot.rows)sheet.addRow([row.id,cellText(row.name),row.gender==='MALE'?'男众':row.gender==='FEMALE'?'女众':'未提供',cellText(row.phone),row.documentType??'',cellText(row.documentNumber),cellText(row.preferences.join('、')),cellText(row.remarks),row.archived?'已归档':'有效']);
 sheet.getRow(1).font={bold:true};sheet.views=[{state:'frozen',ySplit:1}];
 const info=workbook.addWorksheet('说明');info.addRows([['生成时间',snapshot.generatedAt],['资料范围','按生成时选定的当前客档保存，后续客档变化不改写这份文件。'],['证件显示',snapshot.includeFullDocument?'包含完整证件，限授权用途保管。':'证件默认打码。']]);
 return Buffer.from(await workbook.xlsx.writeBuffer());
}
