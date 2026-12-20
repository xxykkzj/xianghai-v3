import { containsKnownIdentityText } from '../known-identity-text.js';
import ExcelJS from 'exceljs';
import { randomUUID } from 'node:crypto';
import { ProtectedBlacklistImportPayloadSchema,type ProtectedBlacklistImportPayload } from '@hms/contracts/server';
export { ProtectedBlacklistImportPayloadSchema } from '@hms/contracts/server';
import { DocumentTypeSchema,PhoneSchema,personalText,type IdentityDocument,type BlacklistImportError } from '@hms/contracts';
import { normalizeIdentityDocument } from '../identity.js';
import { WorkbookError,validateWorkbookArchive } from './workbook-safety.js';
export const BLACKLIST_HEADERS=['姓名','法名','证件类型','证件号','电话','原因'] as const;
export async function createBlacklistWorkbookTemplate(){const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('黑名单');sheet.addRow([...BLACKLIST_HEADERS]);for(let i=1;i<=6;i++){sheet.getColumn(i).numFmt='@';sheet.getColumn(i).width=i===6?40:24;sheet.getCell(1,i).font={bold:true};}sheet.getCell('C1').note='填写 CN_ID、PASSPORT、HK_MACAO_PERMIT 或 TAIWAN_PERMIT；有证件号时必须明确类型。证件可整组留空。';return new Uint8Array(await book.xlsx.writeBuffer());}
export async function parseBlacklistWorkbook(bytes:Uint8Array):Promise<ProtectedBlacklistImportPayload>{
 const errors:BlacklistImportError[]=[];const rows:ProtectedBlacklistImportPayload['rows']=[];
 const error=(rowNumber:number,column:string,code:string,message:string)=>{if(!errors.some(e=>e.rowNumber===rowNumber&&e.column===column))errors.push({rowNumber,column,code,message});};
 try{
  await validateWorkbookArchive(bytes,{compressedBytes:2*1024*1024,totalBytes:20*1024*1024,entryBytes:8*1024*1024,entries:128,rows:10000,xmlNodes:200000,headers:BLACKLIST_HEADERS});
  const book=new ExcelJS.Workbook();await book.xlsx.load(Uint8Array.from(bytes).buffer);const sheet=book.worksheets[0];
  if(book.worksheets.length!==1||!sheet||sheet.name!=='黑名单')throw new WorkbookError('SHEET_INVALID','请使用单张“黑名单”工作表模板。');
  if(sheet.columnCount>6||BLACKLIST_HEADERS.some((h,i)=>sheet.getCell(1,i+1).value!==h))throw new WorkbookError('HEADER_INVALID','请使用系统黑名单模板，不要增减或改动表头。');
  for(let rowNumber=2;rowNumber<=sheet.rowCount;rowNumber++){
   const cells=BLACKLIST_HEADERS.map((_,i)=>sheet.getCell(rowNumber,i+1).value);if(cells.every(v=>v===null||v===undefined||(typeof v==='string'&&!v.trim())))continue;
   if(rows.length>=500)throw new WorkbookError('ROW_LIMIT','每批不能超过500条，请拆分导入。');
   const values=cells.map((v,i)=>{if(v===null||v===undefined)return '';if(typeof v==='string')return v.trim();error(rowNumber,BLACKLIST_HEADERS[i]!,'CELL_TYPE_INVALID','请使用纯文本，不能使用数字、日期、公式、链接或富文本。');return '';});
   const text=(index:number,max:number,required:boolean)=>{const parsed=personalText(max).safeParse(values[index]);if(!parsed.success||(required&&!parsed.data)){error(rowNumber,BLACKLIST_HEADERS[index]!,'TEXT_INVALID','请填写有效文字；证件或电话必须放在专用列。');return '';}return parsed.data;};
   const name=text(0,100,true),dharmaName=text(1,100,false)||null,reason=text(5,500,true);
   const phone=PhoneSchema.safeParse(values[4]);if(!phone.success)error(rowNumber,'电话','PHONE_INVALID','请在电话列填写有效联系电话。');
   let document:IdentityDocument|null=null;
   if(values[2]||values[3]){const type=DocumentTypeSchema.safeParse(values[2]);if(!type.success)error(rowNumber,'证件类型','DOCUMENT_TYPE_INVALID','有证件号时请明确填写支持的证件类型。');else try{document=normalizeIdentityDocument({type:type.data,number:values[3]!});}catch{error(rowNumber,'证件号','IDENTITY_INVALID','证件格式或校验位无效，请核对原表。');}}
   rows.push({id:randomUUID(),rowNumber,name,dharmaName,phone:phone.success?(phone.data||null):null,reason,document});
  }
  if(!rows.length)error(0,'文件','EMPTY_WORKBOOK','请从第二行开始填写黑名单。');
  const known=rows.flatMap(row=>row.document?[row.document.number]:[]);
  for(const row of rows)for(const [key,column] of [['name','姓名'],['dharmaName','法名'],['reason','原因']] as const){const value=row[key];if(value&&containsKnownIdentityText(value,known)){error(row.rowNumber,column,'IDENTITY_IN_TEXT','证件号码只能填写在证件专用列，请清除文字中的证件内容。');if(key==='dharmaName')row[key]=null;else row[key]='';}}
  const documents=new Map<string,number[]>();for(const row of rows)if(row.document){const key=JSON.stringify(row.document);documents.set(key,[...(documents.get(key)??[]),row.rowNumber]);}
  for(const group of documents.values())if(group.length>1)for(const row of group)error(row,'证件号','DUPLICATE_DOCUMENT','本批有相同证件，请逐行核对，不会自动合并。');
  return ProtectedBlacklistImportPayloadSchema.parse({rows,errors});
 }catch(cause){const detail=cause instanceof WorkbookError?cause.detail():null;return {rows:[],errors:[{rowNumber:detail?.rowNumber??0,column:detail?.column??'文件',code:detail?.code??'WORKBOOK_INVALID',message:detail?.message??'文件不是安全有效的 XLSX，请使用系统模板。'}]};}
}
