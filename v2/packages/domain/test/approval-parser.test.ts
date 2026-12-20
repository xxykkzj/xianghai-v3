import { describe, expect, it } from 'vitest';
import { parseApprovalPayload, resolveApprovalCorrection, toSafeApprovalProjection, toReservationPayload } from '../src/server/approval-parser.js';
import { syntheticApprovalForm, syntheticApprovalMapping, approvalTestId } from './helpers/approval-form.js';
import type { ApprovalCorrectionInput } from '@hms/contracts';
const male=['999999','20000101','001','1'].join('');
const female=['999999','20000101','002','X'].join('');
const parse=(rows?:Record<string,string|number|boolean|null>[])=>{const fixture=syntheticApprovalForm(rows);return parseApprovalPayload(fixture.form,syntheticApprovalMapping,fixture.identities);};
const correction=(parsed:ReturnType<typeof parse>)=>({startDate:parsed.startDate,lastNight:parsed.lastNight,declaredDuration:parsed.declaredDuration,referrer:parsed.referrer,rows:parsed.rows.map(row=>({rowId:row.rowId,name:row.name,gender:row.gender,phone:row.phone,document:{action:'KEEP' as const}}))});
describe('M6 independent approval parser and correction',()=>{
 it('[APR-03][APR-04][APR-05] produces a valid protected reservation with date conversion and configurable referrer, ignores department',()=>{
  const fixture=syntheticApprovalForm([{name:'合成男性',document:male,gender:'男',phone:''}]);fixture.form.fields.push({key:'department',label:'部门',componentType:'TextField',value:'不进入订单'});
  const result=parseApprovalPayload(fixture.form,{...syntheticApprovalMapping,referrerSource:'ON_BEHALF_SUBJECT'},fixture.identities);
  expect(result.canCreate).toBe(true);expect(result.during).toEqual({from:'2026-10-03',to:'2026-10-05'});expect(result.referrer).toBe('合成被代提人');
  const reservation=toReservationPayload(result);expect(reservation).toMatchObject({source:'DINGTALK',mode:'PERSON',referrer:'合成被代提人'});expect(JSON.stringify(reservation)).not.toContain('不进入订单');
  expect(toSafeApprovalProjection(result).rows[0]?.document).toEqual({protected:true,type:'CN_ID',masked:'999999********0011'});
 });
 it('[APR-04] requires declared gender and validates CN gender before normalized storage, never infers passport gender',()=>{
  expect(parse([{name:'合成女性',document:female,gender:'男',phone:''}]).issues).toContainEqual(expect.objectContaining({code:'APPROVAL_DOCUMENT_GENDER_MISMATCH',originalRowNumber:1,field:'gender'}));
  expect(parse([{name:'合成男性',document:male,gender:'',phone:''}]).rows[0]?.gender).toBeNull();
  const fixture=syntheticApprovalForm([{name:'合成客人',document:'SYNTH001',gender:'女',phone:''}]);expect(parseApprovalPayload(fixture.form,{...syntheticApprovalMapping,documentType:'PASSPORT'},fixture.identities).canCreate).toBe(true);
 });
 it('[APR-04][IDC-04] invalid original document is absent from normalized payload and KEEP preserves its issue',()=>{
  const parsed=parse([{name:'合成客人',document:'SYNTHETIC-INVALID-PRIVATE',gender:'男',phone:''}]);
  expect(parsed.canCreate).toBe(false);expect(JSON.stringify(parsed)).not.toContain('SYNTHETIC-INVALID-PRIVATE');
  expect(toSafeApprovalProjection(parsed).rows[0]?.document).toEqual({protected:true,type:'CN_ID',masked:'[已隐藏]'});
  const kept=resolveApprovalCorrection(correction(parsed),parsed);expect(kept.issues).toContainEqual(expect.objectContaining({code:'APPROVAL_IDENTITY_INVALID',rowId:approvalTestId(1)}));
  const input=correction(parsed);const cleared=resolveApprovalCorrection({...input,rows:input.rows.map(row=>({...row,document:{action:'CLEAR' as const}}))},parsed);
  expect(cleared.canCreate).toBe(true);expect(cleared.rows[0]?.documentStatus).toBe('ABSENT');
 });
 it('[APR-04][APR-05] deletion preserves source row numbers and cannot borrow an unknown row or send masked input as raw',()=>{
  const parsed=parse([{name:'一',document:male,gender:'男',phone:''},{name:'二',document:'',gender:'女',phone:''}]);const input=correction(parsed);
  expect(resolveApprovalCorrection({...input,rows:input.rows.slice(1)},parsed).rows[0]).toMatchObject({rowId:approvalTestId(2),originalRowNumber:2});
  expect(()=>resolveApprovalCorrection({...input,rows:[{...input.rows[0]!,rowId:approvalTestId(99)}]},parsed)).toThrow();
  const masked=resolveApprovalCorrection({...input,rows:[{...input.rows[0]!,document:{action:'SET',type:'CN_ID',number:'999999********0011'}}]},parsed);expect(masked.canCreate).toBe(false);
 });
 it('[APR-02][APR-03] ambiguity and missing date are actionable; duration errors stay warnings',()=>{
  const fixture=syntheticApprovalForm();fixture.form.fields.push({...fixture.form.fields[0]!});
  const ambiguous=parseApprovalPayload(fixture.form,syntheticApprovalMapping,fixture.identities);expect(ambiguous.issues).toContainEqual(expect.objectContaining({code:'APPROVAL_FIELD_AMBIGUOUS',field:'startDate'}));expect(ambiguous.canCreate).toBe(false);
  for(const duration of [null,'not-a-number',300]){const changed=syntheticApprovalForm();changed.form.fields[2]!.value=duration;const result=parseApprovalPayload(changed.form,syntheticApprovalMapping,changed.identities);expect(result.canCreate).toBe(true);expect(result.issues).toContainEqual(expect.objectContaining({field:'duration',severity:'WARNING',blocks:'NONE'}));}
 });
 it('[APR-04][IDC-04] 500 wholly invalid rows retain bounded safe row errors, 501 rejects without dropping people',()=>{
  const rows=Array.from({length:500},()=>({name:male,document:'private-bad',gender:'',phone:male}));const result=parse(rows);
  expect(result.rows).toHaveLength(500);expect(result.issues).toHaveLength(2000);expect(result.issues.at(-1)?.originalRowNumber).toBe(500);expect(JSON.stringify(result)).not.toContain(male);expect(JSON.stringify(result)).not.toContain('private-bad');
  expect(()=>parse([...rows,rows[0]!])).toThrow();
 });
 it('[APR-02][APR-07] unknown template or revoked source cannot be converted into a reservation',()=>{
  const fixture=syntheticApprovalForm();const unknown=parseApprovalPayload({...fixture.form,templateId:'other'},syntheticApprovalMapping,fixture.identities);expect(unknown.canCreate).toBe(false);expect(()=>toReservationPayload(unknown)).toThrow();
  const revoked=parseApprovalPayload({...fixture.form,finalAction:'REVOKE'},syntheticApprovalMapping,fixture.identities);expect(revoked.canCreate).toBe(false);
 });
});

it('[APR-04] duplicate valid documents identify every source row and explicit removal clears the duplicate issue',()=>{const parsed=parse([{name:'合成甲',document:male,gender:'男',phone:''},{name:'合成乙',document:male,gender:'男',phone:''}]);expect(parsed.canCreate).toBe(false);expect(parsed.issues.filter(i=>i.code==='APPROVAL_IDENTITY_DUPLICATE').map(i=>i.originalRowNumber)).toEqual([1,2]);const input=correction(parsed);input.rows=input.rows.slice(0,1);const fixed=resolveApprovalCorrection(input,parsed);expect(fixed.rows[0]?.rowId).toBe(parsed.rows[0]?.rowId);expect(fixed.canCreate).toBe(true);expect(fixed.issues.some(i=>i.code==='APPROVAL_IDENTITY_DUPLICATE')).toBe(false);});

it('[APR-01][APR-03][IDC-04] running and refused instances validate protected documents without actionable problems or create eligibility',()=>{
 const fixture=syntheticApprovalForm([{name:'',document:male,gender:'女',phone:''}]);
 for(const finalAction of ['START','OTHER','REFUSE'] as const){
  const result=parseApprovalPayload({...fixture.form,finalAction},syntheticApprovalMapping,fixture.identities);
  expect(result.canCreate).toBe(false);expect(result.issues).toEqual([]);
  expect(result.rows[0]?.documentStatus).toBe('VALID');
  expect(()=>toReservationPayload(result)).toThrow();
  const complete=syntheticApprovalForm([{name:'合成访客',document:'',gender:'女',phone:''}]);
  const waiting=parseApprovalPayload({...complete.form,finalAction},syntheticApprovalMapping,complete.identities);
  expect(waiting.canCreate).toBe(false);expect(()=>toReservationPayload(waiting)).toThrow();
 }
 const agreed=parseApprovalPayload(fixture.form,syntheticApprovalMapping,fixture.identities);
 expect(agreed.issues.map(issue=>issue.code)).toContain('APPROVAL_DOCUMENT_GENDER_MISMATCH');
});

describe('M9 approval known document text boundaries',()=>{
 const oldNumber='SYNTHPASSPORTA001',otherNumber='SYNTHPASSPORTB002',newNumber='SYNTHNEWPASSPORTC003';
 const fixture=()=>syntheticApprovalForm([{name:'合成甲',document:oldNumber,gender:'男',phone:''},{name:'合成乙',document:otherNumber,gender:'女',phone:''}]);
 const parsed=()=>{const value=fixture();return parseApprovalPayload(value.form,{...syntheticApprovalMapping,documentType:'PASSPORT'},value.identities);};
 const safeIssue={code:'APPROVAL_PERSONAL_TEXT_INVALID',message:'姓名或推荐人包含本次已知证件号码，已隐藏该字段；请只在专用证件栏保留号码并重新核对。',blocks:'CREATE',severity:'BLOCKING'};
 it.each(['PASSPORT','HK_MACAO_PERMIT','TAIWAN_PERMIT'] as const)('[IDC-04][APR-04] %s names/referrer reject cross-row known identities without altering raw source',documentType=>{
  const value=syntheticApprovalForm([{name:`合成 ${otherNumber}`,document:oldNumber,gender:'男',phone:''},{name:'合成乙',document:otherNumber,gender:'女',phone:''}]);value.form.submitter!.name=`合成 ${oldNumber}`;
  const raw=JSON.stringify(value.form),result=parseApprovalPayload(value.form,{...syntheticApprovalMapping,documentType},value.identities);
  expect(result.rows[0]?.name).toBe('');expect(result.referrer).toBeNull();expect(result.canCreate).toBe(false);
  expect(result.issues).toContainEqual(expect.objectContaining({...safeIssue,field:'name',rowId:approvalTestId(1),originalRowNumber:1}));
  expect(result.issues).toContainEqual(expect.objectContaining({...safeIssue,field:'referrer',rowId:null}));
  const view=JSON.stringify(toSafeApprovalProjection(result));expect(view).not.toContain(oldNumber);expect(view).not.toContain(otherNumber);
  expect(JSON.stringify(result.issues)).not.toContain(oldNumber);expect(JSON.stringify(value.form)).toBe(raw);expect(()=>toReservationPayload(result)).toThrow();
 });
 it.each(['KEEP','CLEAR','SET_OLD','SET_NEW','REMOVED'] as const)('[IDC-04][APR-05] %s correction sanitizes old/new identities in another row and referrer',mode=>{
  const previous=parsed(),input:ApprovalCorrectionInput=correction(previous),raw=mode==='SET_NEW'?newNumber:oldNumber;
  if(mode==='REMOVED')input.rows=input.rows.slice(1);
  else input.rows[0]!.document=mode==='KEEP'||mode==='CLEAR'?{action:mode}:{action:'SET',type:'PASSPORT',number:newNumber};
  input.rows.at(-1)!.name=[...raw.toLowerCase()].join(' - ');input.referrer=[...raw].map(c=>String.fromCharCode(c.charCodeAt(0)+0xfee0)).join('　');
  const result=resolveApprovalCorrection(input,previous);
  expect(result.rows.at(-1)?.name).toBe('');expect(result.referrer).toBeNull();expect(result.canCreate).toBe(false);
  expect(result.issues).toContainEqual(expect.objectContaining({...safeIssue,field:'name',rowId:approvalTestId(2)}));
  expect(result.issues).toContainEqual(expect.objectContaining({...safeIssue,field:'referrer'}));
  expect(()=>toReservationPayload(result)).toThrow();
 });
 it('[IDC-04][APR-05] legacy projection hides known fields and revalidates even a persisted canCreate true',()=>{
  const legacy=parsed();legacy.rows[0]!.name=`合成 ${otherNumber}`;legacy.referrer=`合成 ${oldNumber}`;
  const original=JSON.stringify(legacy),view=toSafeApprovalProjection(legacy);
  expect(view.rows[0]?.name).toBe('');expect(view.referrer).toBeNull();expect(()=>toReservationPayload(legacy)).toThrow();expect(JSON.stringify(legacy)).toBe(original);
 });
 it('[IDC-04][APR-04] invalid dedicated input stays exclusively in the source rather than being copied into a name',()=>{
  const number='SYNTHETIC-INVALID-PRIVATE';const value=syntheticApprovalForm([{name:`合成 ${number}`,document:number,gender:'男',phone:''}]);
  const result=parseApprovalPayload(value.form,syntheticApprovalMapping,value.identities);
  expect(result.rows[0]?.name).toBe('');expect(JSON.stringify(result)).not.toContain(number);expect(result.canCreate).toBe(false);
 });
 it('[IDC-04][APR-05] explicit safe correction clears the text blocker and retains actual dedicated identities',()=>{
  const legacy=parsed();legacy.rows[0]!.name=`合成 ${otherNumber}`;
  const unsafe=resolveApprovalCorrection(correction(legacy),legacy),input:ApprovalCorrectionInput=correction(unsafe);input.rows[0]!.name='合成更正姓名';input.referrer='合成推荐人';
  const fixed=resolveApprovalCorrection(input,unsafe);expect(fixed.canCreate).toBe(true);expect(fixed.issues.some(i=>i.code===safeIssue.code)).toBe(false);
  expect(toReservationPayload(fixed).members[0]?.document?.number).toBe(oldNumber);
 });
 it.each(['START','OTHER','REFUSE'] as const)('[IDC-04][APR-01] %s still hides copied identities without creating actionable issues',finalAction=>{
  const value=syntheticApprovalForm([{name:`合成 ${oldNumber}`,document:oldNumber,gender:'男',phone:''}]);value.form.finalAction=finalAction;
  const result=parseApprovalPayload(value.form,{...syntheticApprovalMapping,documentType:'PASSPORT'},value.identities);
  expect(result.rows[0]?.name).toBe('');expect(result.issues).toEqual([]);expect(result.canCreate).toBe(false);
 });
});
