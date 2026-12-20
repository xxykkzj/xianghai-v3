import ExcelJS from 'exceljs';
import { describe,it,expect } from 'vitest';
import { createBlacklistWorkbookTemplate,parseBlacklistWorkbook } from '../src/server/blacklist-workbook.js';
import { createProtectedBlacklistImportVault } from '../src/server/protected-blacklist-import-vault.js';
import { createProtectedDraftVault } from '../src/server/protected-draft-vault.js';
async function book(rows:unknown[][]){const w=new ExcelJS.Workbook();await w.xlsx.load(Uint8Array.from(await createBlacklistWorkbookTemplate()).buffer);rows.forEach(row=>w.worksheets[0]!.addRow(row));return new Uint8Array(await w.xlsx.writeBuffer());}
describe('PPL-02 IDC-02 IDC-04 bounded blacklist XLSX and protected preview',()=>{
 it('parses six explicit columns and optional identity without guessing document type',async()=>{const result=await parseBlacklistWorkbook(await book([['合成甲','合成法名','PASSPORT','syn000001','0000000000','合成原因'],['合成乙','','','','','合成原因']]));expect(result.errors).toEqual([]);expect(result.rows).toHaveLength(2);expect(result.rows[0]!.document).toEqual({type:'PASSPORT',number:'SYN000001'});expect(result.rows[1]!.document).toBeNull();});
 it('retains row/column errors but never echoes invalid cells or assumes mainland document type',async()=>{const result=await parseBlacklistWorkbook(await book([['合成坏行','','','123456789012345678','','']]));expect(result.errors).toEqual(expect.arrayContaining([expect.objectContaining({rowNumber:2,column:'证件类型'}),expect.objectContaining({rowNumber:2,column:'原因'})]));expect(JSON.stringify(result)).not.toContain('123456789012345678');});
 it('rejects formulas and nontext cells before accepting any workbook rows',async()=>{const result=await parseBlacklistWorkbook(await book([['合成公式','','','','',{formula:'1+1'}]]));expect(result.errors.length).toBeGreaterThan(0);expect(JSON.stringify(result.errors)).not.toContain('1+1');});
 it('keeps duplicate-document rows distinct and refuses each duplicate rather than merging',async()=>{const result=await parseBlacklistWorkbook(await book([['合成甲','','PASSPORT','SYN000002','','合成原因'],['合成乙','','PASSPORT','SYN000002','','合成原因']]));expect(result.rows).toHaveLength(2);expect(new Set(result.rows.map(r=>r.id)).size).toBe(2);expect(result.errors.map(e=>e.rowNumber)).toEqual([2,3]);});
 it('rejects the 501st record and keeps the result bounded',async()=>{const result=await parseBlacklistWorkbook(await book(Array.from({length:501},()=>['合成甲','','','','','合成原因'])));expect(result.rows).toEqual([]);expect(result.errors).toHaveLength(1);expect(result.errors[0]!.code).toBe('ROW_LIMIT');});
 it('authenticates actor, batch and a separate vault namespace',()=>{const config={activeKeyVersion:'synthetic-v1',encryptionKeys:{'synthetic-v1':Buffer.alloc(32,99)}},vault=createProtectedBlacklistImportVault(config),context={batchId:'synthetic-batch',actorId:'synthetic-actor'},payload={rows:[{name:'合成仅密文',number:'SYN000003'}]};const envelope=vault.encrypt(payload,context);expect(JSON.stringify(envelope)).not.toContain('SYN000003');expect(vault.decrypt(envelope,context)).toEqual(payload);expect(()=>vault.decrypt(envelope,{...context,actorId:'other-actor'})).toThrow();expect(()=>vault.decrypt(envelope,{...context,batchId:'other-batch'})).toThrow();expect(()=>createProtectedDraftVault(config).decrypt(envelope,{draftId:context.batchId,actorId:context.actorId})).toThrow();});
 it('IDC-04 rejects the known passport number hidden in name, dharma name or reason without echoing it',async()=>{
  const result=await parseBlacklistWorkbook(await book([['合成 ab-cd 1234','合成 A B C D 1-2-3-4','PASSPORT','ABCD1234','','原因abcd1234']]));
  expect(result.errors.map(e=>e.column).sort()).toEqual(['原因','姓名','法名'].sort());
  expect(JSON.stringify(result.errors)).not.toContain('ABCD1234');
  expect(result.rows[0]!.name).toBe('');expect(result.rows[0]!.dharmaName).toBeNull();expect(result.rows[0]!.reason).toBe('');
 });

});
