import ExcelJS from 'exceljs';
import { randomUUID } from 'node:crypto';
import { TeamNameSchema, PhoneSchema, TeamRosterImportCountsSchema, TeamRosterImportRowSchema, type TeamRosterImportCounts, type TeamRosterImportError, type TeamRosterImportRow, type IdentityDocument } from '@hms/contracts';
import { ProtectedTeamRosterImportPayloadSchema, type ProtectedTeamRosterImportPayload, type ProtectedTeamRosterImportRow } from '@hms/contracts/server';
import { maskIdentityDocument, normalizeIdentityDocument } from '../identity.js';
import { containsKnownIdentityText } from '../known-identity-text.js';
import { WorkbookError, validateWorkbookArchive } from './workbook-safety.js';
export const TEAM_ROSTER_HEADERS=['姓名','性别','身份证号','联系电话'] as const;
export const TEAM_ROSTER_IMPORT_LIMITS={compressedBytes:2*1024*1024,totalBytes:20*1024*1024,entryBytes:8*1024*1024,entries:128,rows:10000,xmlNodes:200000,members:500} as const;
const error=(rowNumber:number,column:TeamRosterImportError['column'],code:string,message:string,relatedRowNumbers:number[]=[],relatedMemberIds:string[]=[]):TeamRosterImportError=>({rowNumber,column,code,message,relatedRowNumbers,relatedMemberIds});
export async function createTeamRosterWorkbookTemplate():Promise<Uint8Array>{
 const book=new ExcelJS.Workbook();book.creator='香海禅寺客房系统';const sheet=book.addWorksheet('名单',{views:[{state:'frozen',ySplit:1}]});sheet.addRow([...TEAM_ROSTER_HEADERS]);
 for(let n=1;n<=4;n++){sheet.getColumn(n).width=n===3?26:22;sheet.getColumn(n).numFmt='@';sheet.getCell(1,n).font={bold:true};}
 sheet.getCell('C1').note='可留空。填写文本格式的大陆身份证号，不能用数字或公式；无效证件请核对或留空后手动补充。';
 sheet.getCell('B1').note='男众或女众；可先留空保存名单，按人分房前必须补全。';
 return new Uint8Array(await book.xlsx.writeBuffer());
}
export function findDuplicateRosterDocuments(rows:readonly ProtectedTeamRosterImportRow[],existing:readonly {id:string;document:IdentityDocument|null}[]=[]):TeamRosterImportError[]{
 const key=(document:IdentityDocument)=>`${document.type}:${document.number}`;const groups=new Map<string,ProtectedTeamRosterImportRow[]>();
 for(const row of rows)if(row.document){const group=groups.get(key(row.document))??[];group.push(row);groups.set(key(row.document),group);}
 const errors:TeamRosterImportError[]=[];
 for(const group of groups.values())for(const row of group){const matches=existing.filter(m=>m.document&&key(m.document)===key(row.document!));
  if(group.length>1||matches.length)errors.push(error(row.rowNumber,'身份证号','DUPLICATE_DOCUMENT','证件与本批或现有名单重复，请核对相关行；系统没有合并或丢弃成员。',group.filter(r=>r.memberId!==row.memberId).map(r=>r.rowNumber),matches.map(m=>m.id)));
 }
 return errors;
}
export function toTeamRosterImportRows(rows:readonly ProtectedTeamRosterImportRow[]):TeamRosterImportRow[]{return rows.map(row=>TeamRosterImportRowSchema.parse({...row,document:maskIdentityDocument(row.document)}));}
export function summarizeTeamRosterRows(rows:readonly ProtectedTeamRosterImportRow[],errors:readonly TeamRosterImportError[]):TeamRosterImportCounts{
 const invalid=new Set(errors.filter(e=>e.rowNumber>=2).map(e=>e.rowNumber));const errorRows=rows.filter(r=>invalid.has(r.rowNumber)).length;
 return TeamRosterImportCountsSchema.parse({totalRows:rows.length,validRows:rows.length-errorRows,errorRows,male:rows.filter(r=>r.gender==='MALE').length,female:rows.filter(r=>r.gender==='FEMALE').length,unknownGender:rows.filter(r=>r.gender===null).length});
}
export async function parseTeamRosterWorkbook(bytes:Uint8Array):Promise<ProtectedTeamRosterImportPayload>{
 try{
  await validateWorkbookArchive(bytes,{...TEAM_ROSTER_IMPORT_LIMITS,headers:TEAM_ROSTER_HEADERS});
  const book=new ExcelJS.Workbook();await book.xlsx.load(Uint8Array.from(bytes).buffer);const sheet=book.worksheets[0];
  if(book.worksheets.length!==1||!sheet||sheet.name!=='名单')throw new WorkbookError('SHEET_INVALID','只接受一个名为“名单”的工作表，请使用系统模板。');
  if(sheet.columnCount>4||TEAM_ROSTER_HEADERS.some((h,i)=>sheet.getCell(1,i+1).value!==h))throw new WorkbookError('HEADER_INVALID','请使用姓名、性别、身份证号、联系电话四列表头，不要添加房号或其他列。');
  const rows:ProtectedTeamRosterImportRow[]=[];const errors:TeamRosterImportError[]=[];const knownNumbers:string[]=[];
  for(let rowNumber=2;rowNumber<=sheet.rowCount;rowNumber++){
   const cells=TEAM_ROSTER_HEADERS.map((_h,i)=>sheet.getCell(rowNumber,i+1).value);
   if(cells.every(v=>v===null||v===undefined||(typeof v==='string'&&v.trim()==='')))continue;
   if(rows.length>=500)throw new WorkbookError('ROSTER_LIMIT','每批名单不能超过500人，请拆分并核对现有名单。');
   const values=cells.map((v,index)=>{if(v===null||v===undefined)return '';if(typeof v==='string')return v.trim();errors.push(error(rowNumber,TEAM_ROSTER_HEADERS[index]!,'CELL_TYPE_INVALID','请按纯文本填写，不能使用数字、日期、公式、链接或富文本。'));return '';});
   if(values[2])knownNumbers.push(values[2]);
   let name=values[0]??'';if(!TeamNameSchema.safeParse(name).success){errors.push(error(rowNumber,'姓名','NAME_INVALID','请填写有效姓名，不要在姓名列填写证件或联系电话。'));name='';}
   const genderValue=(values[1]??'').toUpperCase();const gender=['男','男众','MALE'].includes(genderValue)?'MALE':['女','女众','FEMALE'].includes(genderValue)?'FEMALE':null;
   if(genderValue&&gender===null)errors.push(error(rowNumber,'性别','GENDER_INVALID','性别请填写男众或女众，也可以先留空后补充。'));
   let document:IdentityDocument|null=null;if(values[2])try{document=normalizeIdentityDocument({type:'CN_ID',number:values[2]});}catch{errors.push(error(rowNumber,'身份证号','IDENTITY_INVALID','证件格式或校验位无效，请核对原表，也可以留空后手动补充。'));}
   let phone:string|null=values[3]||null;if(phone!==null&&!PhoneSchema.safeParse(phone).success){errors.push(error(rowNumber,'联系电话','PHONE_INVALID','请填写有效电话，不要把证件号填入联系电话。'));phone=null;}
   rows.push({memberId:randomUUID(),rowNumber,name,gender,phone,document});
  }
  // Invalid document cells still provide a known value for cross-row leakage checks; never persist them.
  for(const row of rows)if(containsKnownIdentityText(row.name,knownNumbers)){row.name='';errors.push(error(row.rowNumber,'姓名','IDENTITY_IN_TEXT','请把证件号码填在专用证件栏，不要写入姓名。'));}
  if(rows.length===0)errors.push(error(0,'文件','EMPTY_WORKBOOK','表格没有名单，请从第二行开始填写。'));
  errors.push(...findDuplicateRosterDocuments(rows));
  // A numeric name already has a precise cell-type error; do not add a second name error.
  // Four columns and 500 rows therefore retain every physical row within the 2000-error bound.
  const seenCells=new Set<string>();
  const localized=errors.filter(item=>{const cell=`${item.rowNumber}:${item.column}`;if(seenCells.has(cell))return false;seenCells.add(cell);return true;});
  return ProtectedTeamRosterImportPayloadSchema.parse({rows,errors:localized});
 }catch(cause:unknown){const detail=cause instanceof WorkbookError?cause.detail():null;return {rows:[],errors:[error(detail?.rowNumber??0,TEAM_ROSTER_HEADERS.includes(detail?.column as typeof TEAM_ROSTER_HEADERS[number])?detail!.column as TeamRosterImportError['column']:'文件',detail?.code??'WORKBOOK_INVALID',detail?.message??'文件不是安全有效的 XLSX，请使用系统模板重新填写。')]};}
}
