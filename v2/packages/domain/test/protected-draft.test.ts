import { describe, expect, it } from 'vitest';
import { normalizeIdentityDocument, maskIdentityDocument } from '../src/identity.js';
import { resolveProtectedDraft, toProtectedDraftView, createProtectedDraftVault, ProtectedDraftPayloadSchema, PROTECTED_DRAFT_MAX_BYTES, createIdentityVault } from '../src/server/index.js';
import type { ReservationDraftInput } from '@hms/contracts';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const input = (count = 1): ReservationDraftInput => ({source:'FRONT_DESK',mode:'PERSON',during:{from:'2026-10-03',to:'2026-10-05'},contact:null,referrer:null,remarks:'合成草稿',members:Array.from({length:count},(_,i)=>({id:id(i+1),personId:null,name:`合成访客${i+1}`,gender:'MALE',phone:null,document:{action:'SET',type:'PASSPORT',number:`TESTP${String(i).padStart(6,'0')}`}}))});
const syntheticIdentity = ['999999','20000101','001','1'].join('');
const key = new Uint8Array(32).fill(47); const ctx={draftId:id(800),actorId:id(801)};
describe('M2 protected draft and identity', () => {
  it('[IDC-05] validates checksum/calendar date and normalizes lowercase X without inferring identity from a name', () => {
    expect(normalizeIdentityDocument({type:'CN_ID',number:syntheticIdentity}).number).toBe(syntheticIdentity);
    expect(()=>normalizeIdentityDocument({type:'CN_ID',number:syntheticIdentity.slice(0,17)+'2'})).toThrow('证件信息校验失败');
    expect(()=>normalizeIdentityDocument({type:'CN_ID',number:['999999','20000231','001','1'].join('')})).toThrow('证件信息校验失败');
    for(const type of ['PASSPORT','HK_MACAO_PERMIT','TAIWAN_PERMIT'] as const) expect(normalizeIdentityDocument({type,number:' testp0001 '}).number).toBe('TESTP0001');
    expect(()=>normalizeIdentityDocument({type:'PASSPORT',number:'******'})).toThrow('证件信息校验失败');
    expect(maskIdentityDocument(null)).toEqual({protected:false,type:null,masked:null});
    expect(maskIdentityDocument({type:'CN_ID',number:syntheticIdentity}).masked).toBe(`${syntheticIdentity.slice(0,6)}********${syntheticIdentity.slice(-4)}`);
  });
  it('[RES-07][IDC-04] KEEP retains only the same member document, CLEAR removes it and views never contain the number', () => {
    const stored=resolveProtectedDraft(input()); const next=input(); next.members[0]!.document={action:'KEEP'};
    expect(resolveProtectedDraft(next,stored).members[0]!.document).toEqual(stored.members[0]!.document);
    expect(()=>resolveProtectedDraft(next)).toThrow('原草稿中没有可保留的证件');
    next.members[0]!.personId=id(950);expect(()=>resolveProtectedDraft(next,stored)).toThrow();next.members[0]!.personId=null;
    next.members[0]!.document={action:'CLEAR'};expect(resolveProtectedDraft(next,stored).members[0]!.document).toBeNull();
    const view=toProtectedDraftView(stored);expect(JSON.stringify(view)).not.toContain('TESTP000000');expect(view.members[0]!.document.protected).toBe(true);
    expect(ProtectedDraftPayloadSchema.safeParse(view).success).toBe(false);
  });
  it('[RES-07][IDC-04] encrypts a complete 500-person draft with fresh nonces and authenticated owner/draft/version', () => {
    const vault=createProtectedDraftVault({activeKeyVersion:'test-v1',encryptionKeys:{'test-v1':key}});const stored=resolveProtectedDraft(input(500));
    const a=vault.encrypt(stored,ctx),b=vault.encrypt(stored,ctx);expect(a.nonce).not.toBe(b.nonce);expect(JSON.stringify(a)).not.toContain('TESTP000000');
    expect(ProtectedDraftPayloadSchema.parse(vault.decrypt(a,ctx)).members).toHaveLength(500);
    expect(()=>vault.decrypt(a,{...ctx,actorId:id(802)})).toThrow();expect(()=>vault.decrypt(a,{...ctx,draftId:id(803)})).toThrow();
    expect(()=>vault.decrypt({...a,keyVersion:'unknown'},ctx)).toThrow();expect(()=>vault.decrypt({...a,tag:'A'.repeat(22)},ctx)).toThrow();
  });
  it('[IDC-04][RES-07] enforces UTF-8 byte limits and key rotation without widening the identity vault', () => {
    const vault=createProtectedDraftVault({activeKeyVersion:'test-v1',encryptionKeys:{'test-v1':key}});
    expect(()=>vault.encrypt({payload:'界'.repeat(800000)},ctx)).toThrow('草稿超过安全保存上限');
    const envelope=vault.encrypt({message:'合成'},ctx);const rotated=createProtectedDraftVault({activeKeyVersion:'test-v2',encryptionKeys:{'test-v1':key,'test-v2':new Uint8Array(32).fill(48)}});
    expect(rotated.decrypt(envelope,ctx)).toEqual({message:'合成'});expect(rotated.encrypt({},ctx).keyVersion).toBe('test-v2');
    expect(()=>createProtectedDraftVault({activeKeyVersion:'missing',encryptionKeys:{}})).toThrow();
    expect(()=>createProtectedDraftVault({activeKeyVersion:'test-v1',encryptionKeys:{'test-v1':new Uint8Array(31)}})).toThrow();
  });
});

it('[IDC-05][RES-07] invalid document and KEEP failures carry safe member paths and no input value', () => {
  const data=input(2);data.members[1]!.document={action:'SET',type:'CN_ID',number:'9'.repeat(18)};
  try { resolveProtectedDraft(data);expect.fail('invalid document must reject'); } catch(error) {
    expect(error).toMatchObject({code:'IDENTITY_INVALID',memberId:id(2),rowNumber:2,field:`members.${id(2)}.document.number`});
    expect(JSON.stringify(error)).not.toContain('9'.repeat(18));
  }
  data.members[1]!.document={action:'KEEP'};
  try { resolveProtectedDraft(data);expect.fail('missing previous member must reject'); } catch(error) {
    expect(error).toMatchObject({code:'DRAFT_DOCUMENT_MISSING',memberId:id(2),rowNumber:2,field:`members.${id(2)}.document`});
  }
});
it('[IDC-04][RES-07] keeping a cleared value and reordering 500 members preserve the same stable identities', () => {
  const data=input(500);data.members[0]!.document={action:'CLEAR'};
  const original=resolveProtectedDraft(data);
  const reordered={...data,members:[...data.members].reverse().map(member=>({...member,document:{action:'KEEP' as const}}))};
  const saved=resolveProtectedDraft(reordered,original);
  expect(saved.members[0]!.document?.number).toBe('TESTP000499');expect(saved.members[499]!.document).toBeNull();
  expect(toProtectedDraftView(saved).members[0]!.id).toBe(id(500));
});
it('[IDC-05] lowercase X is normalized and masked values cannot be submitted as document numbers', () => {
  const lower=['999999','20000101','002','x'].join('');expect(normalizeIdentityDocument({type:'CN_ID',number:lower}).number.endsWith('X')).toBe(true);
  expect(()=>normalizeIdentityDocument({type:'CN_ID',number:'999999********0011'})).toThrow('证件信息校验失败');
});

it('[IDC-04][RES-07] draft byte boundary is exact and malformed AEAD fields fail without exposing input', () => {
  const vault=createProtectedDraftVault({activeKeyVersion:'test-v1',encryptionKeys:{'test-v1':key}});
  const payload='a'.repeat(PROTECTED_DRAFT_MAX_BYTES-2);
  const encrypted=vault.encrypt(payload,ctx);expect((vault.decrypt(encrypted,ctx) as string).length).toBe(payload.length);
  expect(()=>vault.encrypt(payload+'a',ctx)).toThrow('草稿超过安全保存上限');
  for(const modified of [{...encrypted,nonce:encrypted.nonce+'='},{...encrypted,ciphertext:'?invalid'},{...encrypted,algorithm:'AES-128-GCM'},{...encrypted,tag:'A'.repeat(21)}]) {
    expect(()=>vault.decrypt(modified as typeof encrypted,ctx)).toThrow('草稿信息校验失败');
  }
});
it('[IDC-04] draft key configuration is copied and the separate single-document vault still rejects over 256 characters', () => {
  const mutable=new Uint8Array(32).fill(49);const vault=createProtectedDraftVault({activeKeyVersion:'test-v1',encryptionKeys:{'test-v1':mutable}});
  const encrypted=vault.encrypt({synthetic:true},ctx);mutable.fill(50);expect(vault.decrypt(encrypted,ctx)).toEqual({synthetic:true});
  const identity=createIdentityVault({activeKeyVersion:'test-v1',encryptionKeys:{'test-v1':key},hmacKey:new Uint8Array(32).fill(51)});
  expect(()=>identity.encrypt('a'.repeat(257),{personId:id(1),documentType:'PASSPORT'})).toThrow('证件号码长度不符合要求');
});

describe('M9 known identities in ordinary draft fields', () => {
  const oldNumber='SYNTHPASSPORTA001', otherNumber='SYNTHPASSPORTB002', newNumber='SYNTHNEWPASSPORTC003';
  const make=():ReservationDraftInput=>({...input(2),team:{name:'合成课程',categoryId:id(980)},source:'TEAM',contact:{name:'合成联系人',phone:'1234567'},members:input(2).members.map((member,index)=>({...member,document:{action:'SET',type:'PASSPORT',number:index===0?oldNumber:otherNumber}}))});
  const expectedMessage='请把完整证件号码填在专用证件栏，不要写入姓名、联系人、推荐人、团队名称或备注。';
  const fields=['remarks','referrer','contact.name','team.name',`members.${id(1)}.name`,`members.${id(2)}.name`] as const;
  function fill(data:ReservationDraftInput,field:typeof fields[number],value:string){
    if(field==='remarks'||field==='referrer')data[field]=value;
    else if(field==='contact.name')data.contact!.name=value;
    else if(field==='team.name')data.team!.name=value;
    else data.members[field===`members.${id(1)}.name`?0:1]!.name=value;
  }
  function rejects(run:()=>unknown,field:string,raw:string){
    let failure:unknown;try{run();}catch(error){failure=error;}
    expect(failure).toMatchObject({code:'VALIDATION_ERROR',fields:[{field,message:expectedMessage}]});
    expect(String(failure)).not.toContain(raw);expect(JSON.stringify(failure)).not.toContain(raw);
  }
  it.each(fields)('[IDC-04] new draft rejects a known other-member passport in %s',field=>{
    const data=make();fill(data,field,`合成核对 ${otherNumber}`);
    rejects(()=>resolveProtectedDraft(data),field,otherNumber);
  });
  it.each(['KEEP','CLEAR','SET_OLD','SET_NEW','REMOVED'] as const)('[IDC-04] %s preserves all previous identity context for remarks validation',mode=>{
    const previous=resolveProtectedDraft(make()),data=make();
    if(mode==='REMOVED')data.members=data.members.slice(1);
    else data.members[0]!.document=mode==='KEEP'||mode==='CLEAR'?{action:mode}:{action:'SET',type:'PASSPORT',number:newNumber};
    const raw=mode==='SET_NEW'?newNumber:oldNumber;data.remarks=`合成核对 ${raw}`;
    rejects(()=>resolveProtectedDraft(data,previous),'remarks',raw);
  });
  it.each([
    (value:string)=>value.toLowerCase(),
    (value:string)=>[...value].join(' - '),
    (value:string)=>[...value].map(c=>String.fromCharCode(c.charCodeAt(0)+0xfee0)).join('　'),
  ])('[IDC-04] normalized variants cannot hide known document text',variant=>{
    const data=make(),raw=variant(oldNumber);data.referrer=`合成核对 ${raw}`;
    rejects(()=>resolveProtectedDraft(data),'referrer',raw);
  });
  it('[IDC-04] the view of a legacy encrypted payload fails closed before returning a known number in free text',()=>{
    const payload=resolveProtectedDraft(make());payload.members[1]!.name=`合成 ${oldNumber}`;
    rejects(()=>toProtectedDraftView(payload),`members.${id(2)}.name`,oldNumber);
  });
  it('[IDC-04] ordinary text, dedicated phone/document fields and unchanged safe identity operations remain allowed',()=>{
    const data=make();data.remarks='课程 A001，房号 203，预计 20 人';data.referrer='合成推荐人';
    const first=resolveProtectedDraft(data),next=make();next.members[0]!.document={action:'CLEAR'};next.members[1]!.document={action:'KEEP'};
    const result=resolveProtectedDraft(next,first),view=toProtectedDraftView(result);
    expect(result.members[0]!.document).toBeNull();expect(result.members[1]!.document?.number).toBe(otherNumber);
    expect(view.contact?.phone).toBe('1234567');expect(JSON.stringify(view)).not.toContain(otherNumber);
  });
});
