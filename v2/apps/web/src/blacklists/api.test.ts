import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { BlacklistImportMutationResponseSchema, SessionResponseSchema, capabilitiesForRoles } from '@hms/contracts';
import { RequestFailure } from '../api';
import { useSession } from '../stores/session';
import { useBlacklistOperation, useBlacklistSearch } from './api';
const mock=vi.hoisted(()=>({request:vi.fn()}));vi.mock('../api',async original=>({...await original<typeof import('../api')>(),request:mock.request}));
const id='00000000-0000-4000-8000-000000000001';const scopes:ReturnType<typeof effectScope>[]=[];let storage:Map<string,string>,written:string[];
function model<T>(run:()=>T){const scope=effectScope();scopes.push(scope);return scope.run(run)!;}
beforeEach(()=>{setActivePinia(createPinia());const session=useSession();session.acceptLogin(SessionResponseSchema.parse({staff:{id,name:'合成管理员',status:'ACTIVE'},roles:['ADMIN'],capabilities:capabilitiesForRoles(['ADMIN']),csrfToken:'T'.repeat(43)}),session.epoch);mock.request.mockReset();storage=new Map();written=[];vi.stubGlobal('sessionStorage',{getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>{storage.set(key,value);written.push(value);},removeItem:(key:string)=>storage.delete(key)});});
afterEach(()=>{scopes.splice(0).forEach(scope=>scope.stop());vi.unstubAllGlobals();});
it('IDC-03 黑名单姓名搜索只在POST正文，不进URL或回执存储',async()=>{const m=model(useBlacklistSearch);mock.request.mockResolvedValue({entries:[],nextCursor:null});await m.search({search:'合成法名',active:'all'});expect(mock.request.mock.calls[0]?.[0]).toBe('/api/blacklist-entries/search');expect(mock.request.mock.calls[0]?.[2].body).toEqual({search:'合成法名',active:'all'});expect(written).toEqual([]);});
it('IDC-03 Excel丢响应同key核对且浏览器仅保存UUID，不保存文件正文',async()=>{const done=vi.fn(async()=>{}),m=model(()=>useBlacklistOperation('import',done));mock.request.mockRejectedValueOnce(new RequestFailure('unknown','CONNECTION_INTERRUPTED','合成断网')).mockResolvedValueOnce({batch:{id,version:1,state:'PREVIEW'}});await m.run(`/api/blacklist-imports/${id}`,{filename:'合成名单.xlsx',contentBase64:'synthetic-private-file'},BlacklistImportMutationResponseSchema,'PUT');await m.reconcile();expect(mock.request.mock.calls[0]?.[2]).toEqual(mock.request.mock.calls[1]?.[2]);expect(written.every(value=>/^[a-f0-9-]{36}$/.test(value))).toBe(true);expect(written.join()).not.toContain('synthetic-private-file');});
it('IDC-03 导入刷新恢复读取安全批次回执，不重传文件',async()=>{storage.set(`hms:reservation-operation:${id}:blacklist:import`,id);const done=vi.fn(async()=>{}),m=model(()=>useBlacklistOperation('import',done));mock.request.mockResolvedValue({state:'COMPLETED',status:200,body:{batch:{id,version:1,state:'PREVIEW'}}});await m.reconcile();expect(mock.request.mock.calls[0]?.[0]).toBe(`/api/blacklist-operations/${id}`);expect(mock.request.mock.calls[0]?.[2]).toBeUndefined();expect(done).toHaveBeenCalledWith({batch:{id,version:1,state:'PREVIEW'}});});

it('IDC-03 未收到上传的回执时可重选文件用原UUID提交，文件始终只在内存',async()=>{
 const key=crypto.randomUUID();storage.set(`hms:reservation-operation:${id}:blacklist:import`,key);const done=vi.fn(async()=>{}),m=model(()=>useBlacklistOperation('import',done));mock.request.mockResolvedValueOnce({state:'NOT_FOUND'});await m.reconcile();expect(m.blocked.value).toBe(false);
 mock.request.mockResolvedValueOnce({batch:{id,version:1,state:'PREVIEW'}});await m.run(`/api/blacklist-imports/${id}`,{filename:'合成重选.xlsx',contentBase64:'SYNTHETIC-FILE-CONTENT'},BlacklistImportMutationResponseSchema,'PUT');expect(mock.request.mock.calls[1]?.[2]).toMatchObject({idempotencyKey:key,method:'PUT'});expect(written).toEqual([]);expect(done).toHaveBeenCalledOnce();
});
