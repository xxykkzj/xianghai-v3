import { describe, expect, it } from 'vitest';
import type { ApprovalMappingInput } from '@hms/contracts';
import { ProviderApprovalFormSchema, ProtectedApprovalPayloadSchema } from '@hms/contracts/server';
import { parseApprovalPayload, toReservationPayload, toSafeApprovalProjection } from '../src/server/approval-parser.js';
import { syntheticApprovalForm, syntheticApprovalMapping } from './helpers/approval-form.js';

const rangeMapping={...syntheticApprovalMapping,fields:{dateRange:{key:'lodging'},table:{key:'people'}}} satisfies ApprovalMappingInput;
function fixture(value:unknown=['2025-10-09','2025-10-10','2']){
 const original=syntheticApprovalForm();
 const form=ProviderApprovalFormSchema.parse({...original.form,fields:[{key:'lodging',label:'入住区间',componentType:'DDDateRangeField',value},original.form.fields[3]!]});
 return {...original,form};
}
function parse(value?:unknown){const sample=fixture(value);return parseApprovalPayload(sample.form,rangeMapping,sample.identities);}
describe('APR-05 structured date-range parsing',()=>{
 it('[APR-03][APR-05] one range creates the same protected reservation as separately mapped dates with an inclusive last night',()=>{
  const result=parse();
  expect(result).toMatchObject({startDate:'2025-10-09',lastNight:'2025-10-10',declaredDuration:2,computedNights:2,during:{from:'2025-10-09',to:'2025-10-11'},canCreate:true,issues:[]});
  const old=syntheticApprovalForm();old.form.fields[0]!.value='2025-10-09';old.form.fields[1]!.value='2025-10-10';
  expect(toReservationPayload(result)).toEqual(toReservationPayload(parseApprovalPayload(old.form,syntheticApprovalMapping,old.identities)));
  const byLabel={...rangeMapping,fields:{dateRange:{label:'入住区间'},table:{key:'people'}}};
  const sample=fixture();expect(parseApprovalPayload(sample.form,byLabel,sample.identities)).toEqual(result);
 });
 it.each([
  {value:['2025-10-09','2025-10-10'],code:'DURATION_MISSING'},
  {value:['2025-10-09','2025-10-10',null],code:'DURATION_MISSING'},
  {value:['2025-10-09','2025-10-10',''],code:'DURATION_MISSING'},
  {value:['2025-10-09','2025-10-10','untrusted-private-duration'],code:'DURATION_INVALID'},
  {value:['2025-10-09','2025-10-10',false],code:'DURATION_INVALID'},
  {value:['2025-10-09','2025-10-10',0],code:'DURATION_INVALID'},
  {value:['2025-10-09','2025-10-10','3'],code:'DURATION_MISMATCH'},
 ])('[APR-04][APR-05] duration $code remains a safe warning and never changes dates',({value,code})=>{
  const result=parse(value);expect(result.canCreate).toBe(true);expect(result.during).toEqual({from:'2025-10-09',to:'2025-10-11'});
  expect(result.issues).toEqual([expect.objectContaining({code,field:'duration',severity:'WARNING',blocks:'NONE'})]);
  expect(JSON.stringify(toSafeApprovalProjection(result))).not.toContain('untrusted-private-duration');
  expect(JSON.stringify(result.issues)).not.toContain('untrusted-private-duration');
  expect(result.issues[0]!.message).not.toContain('手填');
 });
 it.each([
  {value:['2026-10-01','2026-10-01',1],to:'2026-10-02',nights:1},
  {value:['2026-01-31','2026-02-01',2],to:'2026-02-02',nights:2},
  {value:['2026-12-31','2027-01-01',2],to:'2027-01-02',nights:2},
  {value:['2024-02-28','2024-02-29',2],to:'2024-03-01',nights:2},
 ])('[APR-05] inclusive last night crosses calendar boundaries: $to',({value,to,nights})=>{
  expect(parse(value)).toMatchObject({canCreate:true,computedNights:nights,during:{from:value[0],to}});
 });
 it.each([
  {value:[null,'2025-10-10','2'],field:'startDate',code:'APPROVAL_DATE_INVALID'},
  {value:['2025-10-09'],field:'lastNight',code:'APPROVAL_DATE_INVALID'},
  {value:['2025-10-10','2025-10-09','2'],field:'lastNight',code:'APPROVAL_DATE_ORDER'},
  {value:['9999-12-31','9999-12-31','1'],field:'lastNight',code:'APPROVAL_DATE_OVERFLOW'},
  {value:'["2025-10-09","2025-10-10","2"]',field:'startDate',code:'APPROVAL_DATE_INVALID'},
 ])('[APR-04][APR-05] malformed dates produce safe field diagnostics: $code $field',({value,field,code})=>{
  const result=parse(value);expect(result.canCreate).toBe(false);expect(result.issues).toContainEqual(expect.objectContaining({code,field,blocks:'CREATE'}));expect(()=>toReservationPayload(result)).toThrow();
 });
 it('[APR-04][APR-05] ambiguous range and a range selected as roster remain actionable without creating fabricated rows',()=>{
  const sample=fixture();sample.form.fields.push({...sample.form.fields[0]!});
  const ambiguous=parseApprovalPayload(sample.form,rangeMapping,sample.identities);
  expect(ambiguous.canCreate).toBe(false);expect(ambiguous.issues).toContainEqual(expect.objectContaining({code:'APPROVAL_FIELD_AMBIGUOUS',field:'startDate'}));
  const wrong=fixture();const mapping={...rangeMapping,fields:{dateRange:{key:'lodging'},table:{key:'lodging'}}};
  const result=parseApprovalPayload(wrong.form,mapping,[]);
  expect(result.rows).toEqual([]);expect(result.canCreate).toBe(false);expect(result.issues).toContainEqual(expect.objectContaining({code:'APPROVAL_FIELD_MISSING',field:'template'}));
 });
 it('[APR-01][APR-03][APR-07][IDC-04] range progress/refusal preserve R1 waiting semantics and identity validation before protection',()=>{
  const original=syntheticApprovalForm([{name:'合成男性',document:['999999','20000101','001','1'].join(''),gender:'女',phone:''}]);
  const sample=fixture();sample.form.fields[1]=original.form.fields[3]!;
  for(const finalAction of ['START','OTHER','REFUSE'] as const){
   const result=parseApprovalPayload({...sample.form,finalAction},rangeMapping,original.identities);
   expect(result.rows[0]?.documentStatus).toBe('VALID');expect(result.canCreate).toBe(false);expect(result.issues).toEqual([]);expect(()=>toReservationPayload(result)).toThrow();
  }
  const agreed=parseApprovalPayload(sample.form,rangeMapping,original.identities);
  expect(agreed.issues).toContainEqual(expect.objectContaining({code:'APPROVAL_DOCUMENT_GENDER_MISMATCH',originalRowNumber:1}));
  const revoked=parseApprovalPayload({...sample.form,finalAction:'REVOKE'},rangeMapping,original.identities);
  expect(revoked.canCreate).toBe(false);expect(revoked.issues).toContainEqual(expect.objectContaining({code:'APPROVAL_REVOKED'}));
 });
});

it.each([
 {duration:null,code:'DURATION_MISSING',message:'未填写住宿时长，按开始日期和最后住宿的一晚计算。'},
 {duration:'invalid',code:'DURATION_INVALID',message:'手填住宿时长无效，仍按有效住宿日期计算。'},
 {duration:'3',code:'DURATION_MISMATCH',message:'手填住宿时长与日期不一致，请核对；订单按日期计算。'},
])('[APR-04][APR-05][IDC-04] old protected payload with $code can be read and converted without rewriting history',({duration,code,message})=>{
 const current=parse(['2025-10-09','2025-10-10',duration]);
 const historical={...current,issues:current.issues.map(issue=>({...issue,message}))};
 expect(historical.issues).toEqual([expect.objectContaining({code,message})]);
 expect(ProtectedApprovalPayloadSchema.parse(historical)).toEqual(historical);
 expect(toSafeApprovalProjection(historical)).toEqual(toSafeApprovalProjection(current));
 expect(toReservationPayload(historical).during).toEqual({from:'2025-10-09',to:'2025-10-11'});
 expect(historical.issues[0]?.message).toBe(message);
});
