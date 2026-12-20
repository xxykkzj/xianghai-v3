import { randomUUID } from 'node:crypto';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { teamFixture,teamPayload } from './team-test-fixtures.js';
let f:Awaited<ReturnType<typeof teamFixture>>;
beforeAll(async()=>{f=await teamFixture();});afterAll(async()=>{await f?.app.close();});
type Category={id:string;name:string;version:number;archived:boolean};
async function category(){const r=await f.write('/team-categories',{name:`合成课程${randomUUID().slice(0,8)}`},f.admin);expect(r.statusCode,r.body).toBe(201);return r.json<{category:Category}>().category;}
describe('TEAM-07 team category authority and historical snapshots',()=>{
 it('TEAM-07: five initial categories are available; only current administrators can maintain them',async()=>{
  const r=await f.read('/team-categories');expect(r.statusCode,r.body).toBe(200);const names=r.json<{categories:Category[]}>().categories.map(c=>c.name);
  for(const name of ['平台课程','基金会','VIP 团队','定制团队','非定制团队'])expect(names).toContain(name);
  expect((await f.write('/team-categories',{name:'合成前台拒绝'})).statusCode).toBe(403);
  expect((await f.read('/team-categories',f.cleaner)).statusCode).toBe(403);
 });
 it('TEAM-01 TEAM-07: category rename/archive never rewrites existing team order snapshots',async()=>{
  const c=await category();const r=await f.create({...teamPayload(2),team:{name:'合成历史团队',categoryId:c.id}});
  expect(r).toMatchObject({team:{name:'合成历史团队',categoryId:c.id,categoryNameSnapshot:c.name}});
  const renamed=await f.write(`/team-categories/${c.id}`,{expectedVersion:c.version,name:'合成更名课程'},f.admin,'PUT');expect(renamed.statusCode,renamed.body).toBe(200);
  const next=renamed.json<{category:Category}>().category;
  const archived=await f.write(`/team-categories/${c.id}/archive`,{expectedVersion:next.version},f.admin);expect(archived.statusCode,archived.body).toBe(200);
  expect((await f.read(`/reservations/${r.id}`)).json()).toMatchObject({reservation:{team:{categoryNameSnapshot:c.name}}});
  const d=await f.draft({...teamPayload(),team:{name:'合成拒绝归档类别',categoryId:c.id}});
  expect((await f.write('/reservations',{draftId:d.id,draftVersion:d.version})).statusCode).toBe(409);
 });
 it('TEAM-07 INV-G: category mutations replay exactly, reject stale versions, and record one audit',async()=>{
  const key=randomUUID(),name=`合成幂等类别${randomUUID().slice(0,8)}`;
  const a=await f.write('/team-categories',{name},f.admin,'POST',key),b=await f.write('/team-categories',{name},f.admin,'POST',key);expect(a.statusCode,a.body).toBe(201);expect(b.json()).toEqual(a.json());
  const c=a.json<{category:Category}>().category;
  const update=await f.write(`/team-categories/${c.id}`,{expectedVersion:c.version,name:'合成版本更新'},f.admin,'PUT');expect(update.statusCode,update.body).toBe(200);
  expect((await f.write(`/team-categories/${c.id}/archive`,{expectedVersion:c.version},f.admin)).json()).toMatchObject({code:'STALE_VERSION'});
  expect(await f.app.runtime.db.selectFrom('audit_event').select('id').where('entity_id','=',c.id).where('action','=','reservation.team-category.created').execute()).toHaveLength(1);
 });
});
