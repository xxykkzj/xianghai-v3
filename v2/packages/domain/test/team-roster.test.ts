import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import * as server from '../src/server/index.js';
import { createSyntheticTeamRosterWorkbook as workbook } from './helpers/team-roster-workbook.js';
const syntheticId='110101199001010015';
const valid=['合成客','男众',syntheticId,'13000000000'];
describe('TEAM-02 TEAM-08 protected roster workbook',()=>{
 it('TEAM-02 creates a real four-column workbook and keeps valid text values protected in views',async()=>{
  const bytes=await server.createTeamRosterWorkbookTemplate();expect([...bytes.slice(0,2)]).toEqual([80,75]);
  const parsed=await server.parseTeamRosterWorkbook(await workbook([valid]));expect(parsed.errors).toEqual([]);expect(parsed.rows[0]?.document).toMatchObject({type:'CN_ID',number:syntheticId});
  expect(JSON.stringify(server.toTeamRosterImportRows(parsed.rows))).not.toContain(syntheticId);
 });
 it('TEAM-02 numeric documents and unsafe names are row errors without original cell echoes',async()=>{
  const parsed=await server.parseTeamRosterWorkbook(await workbook([['13000000000','男',110101199001010015,'证件不能放电话']]));
  expect(parsed.errors.map(e=>e.column)).toEqual(expect.arrayContaining(['姓名','身份证号','联系电话']));expect(JSON.stringify(parsed)).not.toContain('110101199001010015');expect(parsed.rows[0]?.phone).toBeNull();
 });
 it('TEAM-02 duplicate identities retain all rows and relate their positions, name/phone alone never dedupes',async()=>{
  const parsed=await server.parseTeamRosterWorkbook(await workbook([valid,valid,['合成同名','女','','13000000000'],['合成同名','女','','13000000000']]));
  expect(parsed.rows).toHaveLength(4);expect(parsed.errors.filter(e=>e.code==='DUPLICATE_DOCUMENT')).toHaveLength(2);expect(parsed.errors[0]?.relatedRowNumbers).toContain(3);
 });
 it('TEAM-02 formulas and external links fail safely before ExcelJS expands content',async()=>{
  for(const value of [{formula:'1+1',result:2},{text:'合成',hyperlink:'https://example.invalid/'}]){
   const parsed=await server.parseTeamRosterWorkbook(await workbook([['合成客','男',value,'']]));expect(parsed.rows).toEqual([]);expect(parsed.errors).toHaveLength(1);
  }
 });
 it('TEAM-08 accepts 500 nonblank rows across empty lines and rejects a 501st without partial success',async()=>{
  const rows=Array.from({length:500},(_,i)=>[`合成客${i}`,i%2?'女':'男','','']);rows.splice(3,0,[]);
  const parsed=await server.parseTeamRosterWorkbook(await workbook(rows));expect(parsed.rows).toHaveLength(500);expect(parsed.errors).toEqual([]);
  expect(server.summarizeTeamRosterRows(parsed.rows,parsed.errors)).toEqual({totalRows:500,validRows:500,errorRows:0,male:250,female:250,unknownGender:0});
  const over=await server.parseTeamRosterWorkbook(await workbook([...rows,valid]));expect(over.rows).toEqual([]);expect(over.errors[0]?.code).toBe('ROSTER_LIMIT');
 });
 it('TEAM-02 template text formatting prevents Excel coercion and rejects extra columns',async()=>{
  const book=new ExcelJS.Workbook();await book.xlsx.load(Uint8Array.from(await server.createTeamRosterWorkbookTemplate()).buffer);const sheet=book.getWorksheet('名单')!;expect(sheet.getColumn(3).numFmt).toBe('@');expect(sheet.getColumn(4).numFmt).toBe('@');
  const parsed=await server.parseTeamRosterWorkbook(await workbook([[...valid,'多余房号']]));expect(parsed.rows).toEqual([]);expect(parsed.errors).not.toEqual([]);
 });
});
describe('TEAM-02 IDC-04 protected import context',()=>{
 it('binds batch, owner and draft, uses fresh nonces and rejects cross-purpose draft envelopes',()=>{
  const config={activeKeyVersion:'test',encryptionKeys:{test:new Uint8Array(32).fill(7)}};
  const vault=server.createProtectedRosterImportVault(config),context={batchId:'batch',actorId:'actor',draftId:'draft'};
  const a=vault.encrypt({synthetic:true},context),b=vault.encrypt({synthetic:true},context);expect(a.nonce).not.toBe(b.nonce);expect(vault.decrypt(a,context)).toEqual({synthetic:true});
  for(const change of [{batchId:'other'},{actorId:'other'},{draftId:'other'}])expect(()=>vault.decrypt(a,{...context,...change})).toThrow();
  const draft=server.createProtectedDraftVault(config).encrypt({synthetic:true},{draftId:'batch',actorId:'actor'});expect(()=>vault.decrypt(draft,context)).toThrow();
 });
});

it('TEAM-02 TEAM-08 keeps all 500 invalid rows and one precise error per cell within the 2000-error bound', async () => {
 const parsed = await server.parseTeamRosterWorkbook(await workbook(Array.from({length:500}, () => [1,2,3,4])));
 expect(parsed.rows).toHaveLength(500);
 expect(parsed.errors).toHaveLength(2000);
 expect(new Set(parsed.errors.map(e => `${e.rowNumber}:${e.column}`)).size).toBe(2000);
 expect(parsed.errors.every(e => e.code === 'CELL_TYPE_INVALID')).toBe(true);
 expect(parsed.errors.at(-1)?.rowNumber).toBe(501);
 expect(server.summarizeTeamRosterRows(parsed.rows, parsed.errors)).toEqual({totalRows:500,validRows:0,errorRows:500,male:0,female:0,unknownGender:500});
});

it('TEAM-02 TEAM-08 whitespace-only Excel lines do not consume the 500-member limit', async () => {
 const rows=Array.from({length:500},(_,i)=>[`合成空行客${i}`,'男','','']);
 rows.splice(1,0,['  ','\t','\n','　']);
 const result=await server.parseTeamRosterWorkbook(await workbook(rows));
 expect(result.rows).toHaveLength(500);expect(result.errors).toEqual([]);
 expect(result.rows[1]!.rowNumber).toBe(4);
});
it('TEAM-02 IDC-04 generic vault extraction retains an independently encoded historical draft envelope', () => {
 // Static vector encoded with Node AES-GCM and the older AAD tuple, not this vault's encrypt().
 const envelope={algorithm:'AES-256-GCM' as const,keyVersion:'legacy-v1',nonce:'AAECAwQFBgcICQoL',ciphertext:'J3NyMTT00KJYnzbmksioGbESJXgz22gOhQ',tag:'Q2yJrt1X7Xq1M9-2YPuZaQ'};
 const config={activeKeyVersion:'legacy-v1',encryptionKeys:{'legacy-v1':new Uint8Array(32).fill(47)}};
 expect(server.createProtectedDraftVault(config).decrypt(envelope,{draftId:'legacy-draft',actorId:'legacy-actor'})).toEqual({legacy:'合成草稿'});
 expect(()=>server.createProtectedRosterImportVault(config).decrypt(envelope,{batchId:'legacy-draft',actorId:'legacy-actor',draftId:'legacy-draft'})).toThrow();
});

it('IDC-04 TEAM-02 IDC-05 invalid document text is protected across workbook rows without treating ordinary names as identities', async () => {
 const number='SYNTHDOCABC123DEF4';
 const parsed=await server.parseTeamRosterWorkbook(await workbook([['合成待核','男',number,''],['核对 '+number.toLowerCase().split('').join('-'),'女','',''],['合成ABC123普通姓名','男','','']]));
 expect(parsed.rows).toHaveLength(3);expect(parsed.rows[0]!.document).toBeNull();expect(parsed.rows[1]!.name).toBe('');expect(parsed.rows[2]!.name).toBe('合成ABC123普通姓名');
 expect(parsed.errors).toEqual(expect.arrayContaining([expect.objectContaining({rowNumber:2,column:'身份证号',code:'IDENTITY_INVALID'}),expect.objectContaining({rowNumber:3,column:'姓名',code:'IDENTITY_IN_TEXT'})]));
 expect(JSON.stringify(parsed).toUpperCase().replaceAll('-','')).not.toContain(number);
});
