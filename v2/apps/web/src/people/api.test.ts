import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { capabilitiesForRoles, PersonWriteResponseSchema, SessionResponseSchema, type Role } from '@hms/contracts';
import { useSession } from '../stores/session';
import { RequestFailure } from '../api';
import { usePeopleOperation, usePeopleSearch } from './api';
const mock=vi.hoisted(()=>({request:vi.fn()}));
vi.mock('../api',async original=>({...await original<typeof import('../api')>(),request:mock.request}));
const id='00000000-0000-4000-8000-000000000001';
const scopes:ReturnType<typeof effectScope>[]=[];let store:Map<string,string>, writes:string[];
function login(role:Role='ADMIN'){const session=useSession();session.acceptLogin(SessionResponseSchema.parse({staff:{id,name:'合成员工',status:'ACTIVE'},roles:[role],capabilities:capabilitiesForRoles([role]),csrfToken:'T'.repeat(43)}),session.epoch);}
function scope<T>(run:()=>T){const value=effectScope();scopes.push(value);return{value,model:value.run(run)!};}
beforeEach(()=>{setActivePinia(createPinia());mock.request.mockReset();store=new Map();writes=[];vi.stubGlobal('sessionStorage',{getItem:(key:string)=>store.get(key)??null,setItem:(key:string,value:string)=>{store.set(key,value);writes.push(value);},removeItem:(key:string)=>store.delete(key)});vi.stubGlobal('localStorage',{setItem:vi.fn()});login();});
afterEach(()=>{scopes.splice(0).forEach(value=>value.stop());vi.unstubAllGlobals();});
it('PPL-01 IDC-02 姓名/证件搜索仅POST正文，查询不写URL或浏览器存储',async()=>{const s=scope(usePeopleSearch);mock.request.mockResolvedValue({items:[],nextCursor:null});const body={query:'合成访客',archived:false,document:{type:'PASSPORT' as const,number:'SYNTHETIC123456'}};await s.model.search(body);expect(mock.request.mock.calls[0]?.[0]).toBe('/api/people/search');expect(mock.request.mock.calls[0]?.[2].body).toEqual(body);expect(mock.request.mock.calls[0]?.[2].method).toBe('POST');expect(writes).toEqual([]);expect(localStorage.setItem).not.toHaveBeenCalled();});
it('PPL-01 较旧搜索或失权后迟到个人资料不覆盖当前页面',async()=>{const s=scope(usePeopleSearch);let resolve:(value:unknown)=>void=()=>{};mock.request.mockReturnValueOnce(new Promise(done=>{resolve=done;})).mockResolvedValueOnce({items:[],nextCursor:id});const first=s.model.search({query:'先前访客',archived:false});await s.model.search({query:'当前访客',archived:false});resolve({items:[],nextCursor:null});await first;expect(s.model.value.value?.nextCursor).toBe(id);mock.request.mockReturnValueOnce(new Promise(done=>{resolve=done;}));const late=s.model.search({query:'合成访客',archived:false});useSession().clear();resolve({items:[],nextCursor:id});await late;expect(s.model.value.value).toBeNull();});
it('PPL-01 无权限搜索不调用API，关闭页面销毁已读取资料',async()=>{login('HOUSEKEEPING');const s=scope(usePeopleSearch);await s.model.search({query:'合成访客',archived:false});expect(mock.request).not.toHaveBeenCalled();s.value.stop();expect(s.model.value.value).toBeNull();});
it('PPL-01 IDC-02 客档写入丢响应保留同key同正文，存储仅UUID',async()=>{const done=vi.fn(async()=>{}),s=scope(()=>usePeopleOperation('new',done));const body={name:'合成访客',document:{type:'PASSPORT',number:'SYNTHETIC123456'}};mock.request.mockRejectedValueOnce(new RequestFailure('unknown','CONNECTION_INTERRUPTED','合成断网')).mockResolvedValueOnce({personId:id,version:1,matchedExisting:false});await s.model.run('/api/people',body,PersonWriteResponseSchema);await s.model.reconcile();expect(mock.request.mock.calls[0]?.[2]).toEqual(mock.request.mock.calls[1]?.[2]);expect(writes).toHaveLength(1);expect(writes.every(value=>/^[a-f0-9-]{36}$/.test(value))).toBe(true);expect(done).toHaveBeenCalledWith({personId:id,version:1,matchedExisting:false});});
it('PPL-01 刷新只核对专属安全回执，不重新发送个人资料',async()=>{store.set(`hms:reservation-operation:${id}:people:new`,id);const done=vi.fn(async()=>{}),s=scope(()=>usePeopleOperation('new',done));mock.request.mockResolvedValue({state:'COMPLETED',status:201,body:{personId:id,version:1,matchedExisting:true}});await s.model.reconcile();expect(mock.request.mock.calls[0]?.[0]).toBe(`/api/people/operations/${id}`);expect(mock.request.mock.calls[0]?.[2]).toBeUndefined();expect(done).toHaveBeenCalled();});

it('PPL-01 IDC-02 明确无回执后重填沿用原UUID，不持久化新正文',async()=>{
 const key=crypto.randomUUID();store.set(`hms:reservation-operation:${id}:people:new`,key);const done=vi.fn(async()=>{}),s=scope(()=>usePeopleOperation('new',done));
 expect(s.model.blocked.value).toBe(true);await s.model.run('/api/people',{name:'尚未核对不得提交'},PersonWriteResponseSchema);expect(mock.request).not.toHaveBeenCalled();
 mock.request.mockResolvedValueOnce({state:'NOT_FOUND'});await s.model.reconcile();expect(s.model.blocked.value).toBe(false);
 mock.request.mockResolvedValueOnce({personId:id,version:1,matchedExisting:false});await s.model.run('/api/people',{name:'合成重填客',document:{type:'PASSPORT',number:'SYNTHREENTRY001'}},PersonWriteResponseSchema);
 expect(mock.request.mock.calls[1]?.[2]).toMatchObject({idempotencyKey:key,body:{name:'合成重填客'}});expect(writes).toEqual([]);expect(done).toHaveBeenCalledOnce();expect(store.size).toBe(0);
});
it('PPL-01 改正文与迟到原操作冲突后仍保留原UUID，下一次只查原回执',async()=>{
 const key=crypto.randomUUID(),storageKey=`hms:reservation-operation:${id}:people:new`;store.set(storageKey,key);const done=vi.fn(async()=>{}),s=scope(()=>usePeopleOperation('new',done));
 mock.request.mockResolvedValueOnce({state:'NOT_FOUND'});await s.model.reconcile();mock.request.mockRejectedValueOnce(new RequestFailure('rejected','IDEMPOTENCY_CONFLICT','合成正文冲突',undefined,409));await s.model.run('/api/people',{name:'重填不同内容'},PersonWriteResponseSchema);
 expect(s.model.failure.value?.code).toBe('IDEMPOTENCY_CONFLICT');expect(s.model.blocked.value).toBe(true);expect(store.get(storageKey)).toBe(key);
 mock.request.mockResolvedValueOnce({state:'COMPLETED',status:201,body:{personId:id,version:1,matchedExisting:false}});await s.model.reconcile();expect(mock.request.mock.calls[2]?.[0]).toBe(`/api/people/operations/${key}`);expect(mock.request.mock.calls[2]?.[2]).toBeUndefined();expect(done).toHaveBeenCalledOnce();expect(writes).toEqual([]);
});
it('PPL-01 恢复仅限原页面允许操作，失权及回执读取失败不能重填提交',async()=>{
 store.set(`hms:reservation-operation:${id}:people:new`,id);const s=scope(()=>usePeopleOperation('new',async()=>{}));mock.request.mockResolvedValueOnce({state:'NOT_FOUND'});await s.model.reconcile();
 await s.model.run('/api/people/exports',{personIds:[id]},PersonWriteResponseSchema);expect(mock.request).toHaveBeenCalledTimes(1);
 mock.request.mockRejectedValueOnce(new RequestFailure('rejected','NOT_FOUND','合成路由不可用',undefined,404));await s.model.reconcile();expect(s.model.blocked.value).toBe(true);
 mock.request.mockResolvedValueOnce({state:'NOT_FOUND'});await s.model.reconcile();useSession().clear();expect(s.model.blocked.value).toBe(true);await s.model.run('/api/people',{name:'不可发送'},PersonWriteResponseSchema);expect(mock.request).toHaveBeenCalledTimes(3);expect(store.size).toBe(1);
});
