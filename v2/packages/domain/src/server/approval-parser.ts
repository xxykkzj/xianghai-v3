import { ApprovalCorrectionInputSchema, ApprovalCorrectionViewSchema, ApprovalMappingInputSchema, BusinessDateSchema, PhoneSchema, personalText, type ApprovalCorrectionInput, type ApprovalCorrectionView, type ApprovalField, type ApprovalIssue, type ApprovalMappingInput, type ApprovalSelector, type DocumentType, type IdentityDocument, type PersonGender } from '@hms/contracts';
import { ApprovalRowIdentitySchema, ProtectedApprovalPayloadSchema, ProtectedDraftPayloadSchema, ProviderApprovalFormSchema, ProviderApprovalDateRangeValueSchema, ProviderApprovalTableValueSchema, type ApprovalRowIdentity, type ProtectedApprovalPayload, type ProtectedApprovalRow, type ProtectedDraftPayload, type ProviderApprovalCell, type ProviderApprovalField, type ProviderApprovalForm } from '@hms/contracts/server';
import { ApprovalDomainError, approvalIssue, approvalStayRange, checkDeclaredDuration, cnIdentityGender } from '../approvals.js';
import { maskIdentityDocument, normalizeIdentityDocument } from '../identity.js';
import { containsKnownIdentityText } from '../known-identity-text.js';

import { safeApprovalLink } from './approval-link.js';

interface RowContext {rowId:string;originalRowNumber:number}
function issue(code:ApprovalIssue['code'],field:ApprovalField,row:RowContext|null=null):ApprovalIssue{
 return approvalIssue(code,{field,rowId:row?.rowId??null,originalRowNumber:row?.originalRowNumber??null});
}
function pick(cells:readonly (ProviderApprovalField|ProviderApprovalCell)[],selector:ApprovalSelector|null,field:ApprovalField,issues:ApprovalIssue[],row:RowContext|null=null):unknown{
 if(selector===null)return null;
 const matches=cells.filter(cell=>selector.key!==undefined?cell.key===selector.key:cell.label===selector.label);
 if(matches.length>1){issues.push(issue('APPROVAL_FIELD_AMBIGUOUS',field,row));return null;}
 return matches[0]?.value??null;
}
function safeText(value:unknown,max:number):string|null{
 if(typeof value!=='string')return null;const parsed=personalText(max).safeParse(value);return parsed.success?parsed.data:null;
}
function validDate(value:unknown):string|null{const parsed=BusinessDateSchema.safeParse(value);return parsed.success?parsed.data:null;}
function durationValue(value:unknown):number|null{
 const number=typeof value==='number'?value:typeof value==='string'&&/^\d+$/.test(value.trim())?Number(value.trim()):NaN;
 return Number.isSafeInteger(number)&&number>=0?number:null;
}
function readDocument(raw:unknown,type:DocumentType):Pick<ProtectedApprovalRow,'document'|'documentStatus'|'documentType'>{
 if(raw===null||raw===undefined||raw==='')return {document:null,documentStatus:'ABSENT',documentType:type};
 try{
  if(typeof raw!=='string')throw new Error();
  return {document:normalizeIdentityDocument({type,number:raw}),documentStatus:'VALID',documentType:type};
 }catch{return {document:null,documentStatus:'INVALID',documentType:type};}
}
function validateRow(row:ProtectedApprovalRow):ApprovalIssue[]{
 const issues:ApprovalIssue[]=[];
 if(!row.name)issues.push(issue('APPROVAL_NAME_INVALID','name',row));
 if(row.gender===null)issues.push(issue('APPROVAL_GENDER_MISSING','gender',row));
 if(row.documentStatus==='INVALID')issues.push(issue('APPROVAL_IDENTITY_INVALID','document',row));
 if(row.document!==null){const encodedGender=cnIdentityGender(row.document);if(encodedGender!==null&&row.gender!==null&&encodedGender!==row.gender)issues.push(issue('APPROVAL_DOCUMENT_GENDER_MISMATCH','gender',row));}
 return issues;
}
/** Preserve RAW evidence outside this projection; ordinary fields only receive fixed empty values and safe issues. */
function protectApprovalText<T extends Pick<ProtectedApprovalPayload,'referrer'|'rows'>>(input:T,additionalKnownNumbers:readonly string[]=[]){
 const known=[...new Set([...additionalKnownNumbers,...input.rows.flatMap(row=>row.document?[row.document.number]:[])])];
 const issues:ApprovalIssue[]=[];
 const rows=input.rows.map(row=>{
  if(!containsKnownIdentityText(row.name,known))return row;
  issues.push(issue('APPROVAL_PERSONAL_TEXT_INVALID','name',row));return {...row,name:''};
 });
 let referrer=input.referrer;
 if(referrer!==null&&containsKnownIdentityText(referrer,known)){issues.push(issue('APPROVAL_PERSONAL_TEXT_INVALID','referrer'));referrer=null;}
 return {payload:{...input,referrer,rows},issues};
}
function finalize(input:Pick<ProtectedApprovalPayload,'startDate'|'lastNight'|'declaredDuration'|'referrer'|'rows'> & {approvalLink?:string|null},extra:ApprovalIssue[]=[],duration:unknown=input.declaredDuration,additionalKnownNumbers:readonly string[]=[]):ProtectedApprovalPayload{
 const protectedText=protectApprovalText(input,additionalKnownNumbers),payload=protectedText.payload;
 const issues=[...extra,...protectedText.issues];let during:ProtectedApprovalPayload['during']=null;let computedNights:number|null=null;
 if(payload.startDate===null)issues.push(issue('APPROVAL_DATE_INVALID','startDate'));
 if(payload.lastNight===null)issues.push(issue('APPROVAL_DATE_INVALID','lastNight'));
 if(payload.startDate!==null&&payload.lastNight!==null){
  try{const range=approvalStayRange(payload.startDate,payload.lastNight);during=range.during;computedNights=range.nights;}catch(error){issues.push(issue(error instanceof ApprovalDomainError?error.code:'APPROVAL_DATE_INVALID','lastNight'));}
 }
 if(computedNights!==null)issues.push(...checkDeclaredDuration(duration,computedNights));
 if(payload.rows.length===0)issues.push(approvalIssue('APPROVAL_ROSTER_EMPTY'));
 for(const row of payload.rows)issues.push(...validateRow(row));
 const documents=new Map<string,ProtectedApprovalRow[]>();for(const row of payload.rows){if(row.document){const key=JSON.stringify([row.document.type,row.document.number]);const group=documents.get(key)??[];group.push(row);documents.set(key,group);}}
 for(const group of documents.values())if(group.length>1)for(const row of group)issues.push(issue('APPROVAL_IDENTITY_DUPLICATE','document',row));
 // Preserve the first, most specific diagnostic for each cell. Form-wide conditions retain their distinct codes.
 const unique=new Map<string,ApprovalIssue>();for(const entry of issues){const key=entry.rowId===null?`form:${entry.field??''}:${entry.code}`:`${entry.rowId}:${entry.field??entry.code}`;if(!unique.has(key))unique.set(key,entry);}
 const bounded=[...unique.values()];
 return ProtectedApprovalPayloadSchema.parse({...payload,during,computedNights,issues:bounded,canCreate:during!==null&&!bounded.some(entry=>entry.blocks==='CREATE')});
}
/** Validate canonical rows in memory before the caller saves the first protected form revision. */
export function parseApprovalPayload(formInput:ProviderApprovalForm,mappingInput:ApprovalMappingInput,rowIdentities:readonly ApprovalRowIdentity[]):ProtectedApprovalPayload{
 const checkedForm=ProviderApprovalFormSchema.safeParse(formInput);const checkedMapping=ApprovalMappingInputSchema.safeParse(mappingInput);
 if(!checkedForm.success||!checkedMapping.success)throw new ApprovalDomainError('APPROVAL_DETAILS_UNAVAILABLE');
 const form=checkedForm.data;const mapping=checkedMapping.data;const issues:ApprovalIssue[]=[];
 if(!mapping.enabled||mapping.templateId!==form.templateId)return finalize({startDate:null,lastNight:null,declaredDuration:null,referrer:null,rows:[]},[approvalIssue('APPROVAL_TEMPLATE_IGNORED',{field:'template'})]);
 if(form.finalAction==='REVOKE')issues.push(approvalIssue('APPROVAL_REVOKED',{phase:'SOURCE'}));
 let start:unknown,last:unknown,declared:unknown;
 if('dateRange' in mapping.fields){
  const rawRange=pick(form.fields,mapping.fields.dateRange,'startDate',issues);
  const range=ProviderApprovalDateRangeValueSchema.safeParse(rawRange);
  // Interpret only the explicitly mapped structured control; never guess from arbitrary strings or table cells.
  [start,last,declared]=range.success?range.data:[];
 }else{
  start=pick(form.fields,mapping.fields.startDate,'startDate',issues);
  last=pick(form.fields,mapping.fields.lastNight,'lastNight',issues);
  declared=pick(form.fields,mapping.fields.duration,'duration',issues);
 }
 const table=ProviderApprovalTableValueSchema.safeParse(pick(form.fields,mapping.fields.table,'template',issues));
 if(!table.success)issues.push(approvalIssue('APPROVAL_FIELD_MISSING',{field:'template'}));
 const sourceRows=table.success?table.data:[];
 if(sourceRows.length>500)throw new ApprovalDomainError('APPROVAL_ROSTER_LIMIT');
 const identities=rowIdentities.map(value=>ApprovalRowIdentitySchema.safeParse(value));
 if(identities.some(value=>!value.success)||new Set(rowIdentities.map(value=>value.rowId)).size!==rowIdentities.length)throw new ApprovalDomainError('APPROVAL_DRAFT_STALE');
 const knownNumbers:string[]=[];
 const rows:ProtectedApprovalRow[]=sourceRows.map(source=>{
  // Explicit table validation above excludes date arrays; lookup by source identity, never array position or name.
  const matched=rowIdentities.filter(value=>value.originalRowNumber===source.originalRowNumber&&value.sourceRowKey===source.sourceRowKey);
  if(matched.length!==1||!matched[0])throw new ApprovalDomainError('APPROVAL_DRAFT_STALE');
  const identity=matched[0];const rawName=pick(source.cells,mapping.columns.name,'name',issues,identity);const name=safeText(rawName,100)??'';
  const rawGender=pick(source.cells,mapping.columns.gender,'gender',issues,identity);const genderValue=typeof rawGender==='string'?rawGender.trim():'';
  const gender:PersonGender|null=mapping.genderAliases.male.includes(genderValue)?'MALE':mapping.genderAliases.female.includes(genderValue)?'FEMALE':null;
  const rawPhone=pick(source.cells,mapping.columns.phone,'phone',issues,identity);const phone=rawPhone===null||rawPhone===''?{success:true as const,data:null}:PhoneSchema.safeParse(rawPhone);
  if(!phone.success)issues.push(issue('APPROVAL_PHONE_INVALID','phone',identity));
  const rawDocument=pick(source.cells,mapping.columns.document,'document',issues,identity);
  if(typeof rawDocument==='string')knownNumbers.push(rawDocument);
  const document=readDocument(rawDocument,mapping.documentType);
  return {...identity,memberId:null,name,gender,phone:phone.success?phone.data:null,...document};
 });
 const submitter=mapping.referrerSource==='ACTUAL_SUBMITTER'?form.submitter:form.onBehalfSubject;
 const rawReferrer=mapping.referrerSource==='ON_BEHALF_SUBJECT'&&mapping.onBehalfSubjectName
  ?pick(form.fields,mapping.onBehalfSubjectName,'referrer',issues):submitter?.name??null;
 const referrer=safeText(rawReferrer,100)||null;
 if(mapping.referrerSource==='ON_BEHALF_SUBJECT'&&referrer===null&&!issues.some(entry=>entry.field==='referrer'))issues.push(issue('APPROVAL_FIELD_MISSING','referrer'));
 const parsed=finalize({startDate:validDate(start),lastNight:validDate(last),declaredDuration:durationValue(declared),referrer,rows,approvalLink:safeApprovalLink(form.approvalLink,{instanceId:form.instanceId,corpId:form.corpId})},issues,declared,knownNumbers);
 // Still validate identities before RAW encryption, but unfinished/refused forms need no front-desk correction.
 return form.finalAction==='START'||form.finalAction==='OTHER'||form.finalAction==='REFUSE'?{...parsed,issues:[],canCreate:false}:parsed;
}
export function resolveApprovalCorrection(input:ApprovalCorrectionInput,previousInput:ProtectedApprovalPayload):ProtectedApprovalPayload{
 const parsed=ApprovalCorrectionInputSchema.safeParse(input);const prior=ProtectedApprovalPayloadSchema.safeParse(previousInput);
 if(!parsed.success||!prior.success)throw new ApprovalDomainError('APPROVAL_DRAFT_STALE');
 const previous=prior.data;const byId=new Map(previous.rows.map(row=>[row.rowId,row]));
 const rows=parsed.data.rows.map(row=>{
  const old=byId.get(row.rowId);if(!old)throw new ApprovalDomainError('APPROVAL_DRAFT_STALE');
  let document:Pick<ProtectedApprovalRow,'document'|'documentStatus'|'documentType'>;
  if(row.document.action==='KEEP')document=old.documentStatus==='VALID'&&old.document!==null?readDocument(old.document.number,old.document.type):{document:old.document,documentStatus:old.documentStatus,documentType:old.documentType};
  else if(row.document.action==='CLEAR')document={document:null,documentStatus:'ABSENT',documentType:old.documentType};
  else document=readDocument(row.document.number,row.document.type);
  return {...old,name:row.name,gender:row.gender,phone:row.phone,...document};
 });
 const immutableIssues=previous.issues.filter(entry=>entry.phase==='SOURCE'||entry.code==='APPROVAL_TEMPLATE_IGNORED');
 const knownNumbers=[...previous.rows.flatMap(row=>row.document?[row.document.number]:[]),...parsed.data.rows.flatMap(row=>row.document.action==='SET'?[row.document.number]:[])];
 return finalize({...parsed.data,rows,approvalLink:previous.approvalLink},immutableIssues,parsed.data.declaredDuration,knownNumbers);
}
export function toSafeApprovalProjection(payloadInput:ProtectedApprovalPayload):ApprovalCorrectionView{
 const payload=protectApprovalText(ProtectedApprovalPayloadSchema.parse(payloadInput)).payload;
 return ApprovalCorrectionViewSchema.parse({startDate:payload.startDate,lastNight:payload.lastNight,declaredDuration:payload.declaredDuration,referrer:payload.referrer,rows:payload.rows.map(row=>({rowId:row.rowId,originalRowNumber:row.originalRowNumber,memberId:row.memberId,name:row.name,gender:row.gender,phone:row.phone,document:row.documentStatus==='INVALID'?{protected:true,type:row.documentType,masked:'[已隐藏]'}:maskIdentityDocument(row.document)}))});
}
export function toReservationPayload(input:ProtectedApprovalPayload):ProtectedDraftPayload{
 const parsed=ProtectedApprovalPayloadSchema.parse(input);
 if(!parsed.canCreate)throw new ApprovalDomainError('APPROVAL_DETAILS_UNAVAILABLE');
 // The caller also checks the current authoritative inbox source; this projection alone never authorizes creation.
 // Revalidate canonical facts; persisted canCreate is a projection, never an authorization token.
 const canonical=finalize(parsed,parsed.issues.filter(entry=>entry.blocks==='CREATE'&&entry.field!=='duration'));
 if(!canonical.canCreate||canonical.during===null)throw new ApprovalDomainError('APPROVAL_DETAILS_UNAVAILABLE');
 return ProtectedDraftPayloadSchema.parse({team:null,source:'DINGTALK',mode:'PERSON',during:canonical.during,contact:null,referrer:canonical.referrer,remarks:'',members:canonical.rows.map(row=>({id:row.memberId??row.rowId,personId:null,name:row.name,gender:row.gender,phone:row.phone,document:row.document as IdentityDocument|null}))});
}
