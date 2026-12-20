import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { TeamRosterImportPreviewResponseSchema } from '@hms/contracts';
import { teamFixture, teamPayload } from './team-test-fixtures.js';
let f: Awaited<ReturnType<typeof teamFixture>>;
beforeAll(async()=>{ f=await teamFixture(); }); afterAll(async()=>{ await f?.app.close(); });
async function preview(name:string,phone:string|null) {
 const workbook=new ExcelJS.Workbook(), sheet=workbook.addWorksheet('名单');sheet.addRow(['姓名','性别','身份证号','联系电话']);sheet.addRow([name,'男','',phone??'']);
 const draft=await f.draft(teamPayload()), id=randomUUID();
 const result=await f.write('/team-roster-imports/'+id,{draftId:draft.id,expectedDraftVersion:draft.version,filename:'合成格式名单.xlsx',contentBase64:Buffer.from(await workbook.xlsx.writeBuffer()).toString('base64')},f.front,'PUT');
 expect(result.statusCode,result.body).toBe(200); const initial=TeamRosterImportPreviewResponseSchema.parse(result.json());
 const refreshed=await f.read('/team-roster-imports/'+id); expect(refreshed.statusCode,refreshed.body).toBe(200);expect(TeamRosterImportPreviewResponseSchema.parse(refreshed.json()).warnings).toEqual(initial.warnings);
 return initial;
}
async function entry(name:string,phone:string|null,active=true) {const id=randomUUID();await f.app.runtime.db.insertInto('blacklist_entry').values({id,name,phone,active,reason:'合成格式预检核对'}).execute();return id;}
describe('TEAM-02 PPL-03 IDC-03 M9-S2 preflight uses the approved blacklist comparison rules',()=>{
 it.each(['138-0000-0000','138 0000 0000','+86 13800000000','0086-138-0000-0000','86 (138)00000000'])('equivalent phone %s produces the same exact admin warning on create and refresh',async phone=>{
  const name='合成格式预检'+randomUUID().slice(0,8),id=await entry(name,phone),view=await preview(name,'13800000000');
  expect(view.canCommit).toBe(true);expect(view.warnings.filter(w=>w.kind.startsWith('BLACKLIST_'))).toEqual([expect.objectContaining({rowNumber:2,kind:'BLACKLIST_EXACT',matchIds:[id]})]);
 });
 it.each(['space','wide-space','fullwidth'])('canonical %s name keeps a possible warning without merging',async kind=>{
  const suffix=randomUUID().slice(0,8),name='合成AB'+suffix,variant=kind==='space'?'合成 AB'+suffix:kind==='wide-space'?'合成　AB'+suffix:'合成ＡＢ'+suffix;
  const id=await entry(variant,null),view=await preview(name,null);
  expect(view.canCommit).toBe(true);expect(view.rows[0]?.name).toBe(name);expect(view.warnings.filter(w=>w.kind.startsWith('BLACKLIST_'))).toEqual([expect.objectContaining({kind:'BLACKLIST_POSSIBLE',matchIds:[id]})]);
 });
 it.each(['+88613800000000','86138000000000 ext',null])('foreign, malformed or absent phone %s never becomes exact',async phone=>{
  const name='合成异号预检'+randomUUID().slice(0,8),id=await entry(name,phone),view=await preview(name,'13800000000');
  expect(view.warnings.filter(w=>w.kind.startsWith('BLACKLIST_'))).toEqual([expect.objectContaining({kind:'BLACKLIST_POSSIBLE',matchIds:[id]})]);
 });
 it('inactive matches and a different name with the same phone do not produce a blacklist hint',async()=>{
  const name='合成无匹配预检'+randomUUID().slice(0,8);await entry(name,'13800000000',false);await entry('合成其他姓名'+randomUUID().slice(0,8),'13800000000');
  expect((await preview(name,'13800000000')).warnings.filter(w=>w.kind.startsWith('BLACKLIST_'))).toEqual([]);
 });
 it('all matches decide the warning even when the exact match sorts beyond the hundred displayed ids',async()=>{
  const name='合成多条预检'+randomUUID().slice(0,8);
  await f.app.runtime.db.insertInto('blacklist_entry').values(Array.from({length:101},(_,i)=>({id:(i===100?'ffffffff-ffff-4fff-8fff-': '00000000-0000-4000-8000-')+String(i).padStart(12,'0'),name:name.slice(0,2)+'　'+name.slice(2),phone:i===100?'0086 13800000000':null,reason:'合成多条预检核对'}))).execute();
  const view=await preview(name,'13800000000'),warning=view.warnings.find(w=>w.kind.startsWith('BLACKLIST_'));
  expect(warning?.kind).toBe('BLACKLIST_EXACT');expect(warning?.matchIds).toHaveLength(100);expect(warning?.matchIds).not.toContain('ffffffff-ffff-4fff-8fff-000000000100');
 });
});
