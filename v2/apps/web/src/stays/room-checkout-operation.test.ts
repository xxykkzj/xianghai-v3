import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {effectScope} from 'vue';
import {createPinia,setActivePinia} from 'pinia';
import {capabilitiesForRoles,SessionResponseSchema,RoomCheckoutIntentSchema,RoomCheckoutOperationReceiptSchema,type Role} from '@hms/contracts';
import {useSession} from '../stores/session';
import {RequestFailure} from '../api';
import {useRoomCheckoutOperation} from './room-checkout-operation';
const mock=vi.hoisted(()=>({request:vi.fn()}));
vi.mock('../api',async original=>({...await original<typeof import('../api')>(),request:mock.request}));
const actor='00000000-0000-4000-8000-000000000001',id='00000000-0000-4000-8000-000000000002';
const intent=RoomCheckoutIntentSchema.parse({id,roomId:id,version:3,sourceEventId:null,previousIntentId:null,replacementIntentId:null,retryable:false,occurrenceKind:'NOW',deskId:null,commandId:null,state:'COMPLETED',createdAt:'2026-10-03T00:00:00Z',completedAt:'2026-10-03T00:01:00Z',cancelledAt:null,completionKind:'MANUAL'});
const body={snapshot:'a'.repeat(64),confirmedPerformed:true,reason:'合成逐房核对已完成',impactConfirmation:{snapshot:'b'.repeat(64),confirmed:true}};
let storage:Map<string,string>,written:string[];const scopes:ReturnType<typeof effectScope>[]=[];
function login(role:Role){const session=useSession();session.acceptLogin(SessionResponseSchema.parse({staff:{id:actor,name:'合成员工',status:'ACTIVE'},roles:[role],capabilities:capabilitiesForRoles([role]),csrfToken:'T'.repeat(43)}),session.epoch);}
function model(){const scope=effectScope();scopes.push(scope);const done=vi.fn(async()=>{});return{done,value:scope.run(()=>useRoomCheckoutOperation(id,done))!};}
beforeEach(()=>{setActivePinia(createPinia());storage=new Map();written=[];mock.request.mockReset();vi.stubGlobal('sessionStorage',{getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>{storage.set(key,value);written.push(value);},removeItem:(key:string)=>storage.delete(key)});});
afterEach(()=>{scopes.splice(0).forEach(scope=>scope.stop());vi.unstubAllGlobals();});
it('KEY-09 保洁不能从整房页提交人工确认或设备待办',async()=>{login('HOUSEKEEPING');const m=model();await m.value.write(body);await m.value.write({deskId:id,expectedVersion:3},id);expect(mock.request).not.toHaveBeenCalled();});
it('KEY-09 丢响应保留原UUID/正文；刷新使用整房专属回执，不猜没有执行',async()=>{
 login('FRONT_DESK');const m=model();mock.request.mockRejectedValueOnce(new RequestFailure('unknown','CONNECTION_INTERRUPTED','合成断网')).mockResolvedValueOnce({intent});
 await m.value.write(body);await m.value.operation.reconcile();expect(mock.request.mock.calls[0]?.[2]).toEqual(mock.request.mock.calls[1]?.[2]);expect(m.done).toHaveBeenCalledWith(intent);expect(written.every(value=>/^[a-f0-9-]{36}$/.test(value))).toBe(true);
 storage.set('hms:reservation-operation:'+actor+':room-lock-checkout:'+id,id);const refreshed=model();mock.request.mockResolvedValueOnce({state:'COMPLETED',status:200,body:{intent}});await refreshed.value.operation.reconcile();expect(mock.request.mock.calls[2]?.[0]).toBe('/api/rooms/checkout-operations/'+id);expect(mock.request.mock.calls[2]?.[2]).toBeUndefined();
});
it('KEY-09 STALE拒绝后改确认快照必须新UUID，不能用原幂等号改正文',async()=>{
 login('FRONT_DESK');const m=model();mock.request.mockRejectedValueOnce(new RequestFailure('rejected','STALE_VERSION','合成记录变化',undefined,409)).mockResolvedValueOnce({intent});await m.value.write(body);expect(m.value.operation.pendingKey.value).toBeNull();await m.value.write({...body,snapshot:'b'.repeat(64)});expect(mock.request.mock.calls[0]?.[2].idempotencyKey).not.toBe(mock.request.mock.calls[1]?.[2].idempotencyKey);expect(mock.request.mock.calls[1]?.[2].body.snapshot).toBe('b'.repeat(64));
});
it('KEY-09 已登录撤权后的迟到整房回执不能更新页面',async()=>{login('FRONT_DESK');const m=model();let resolve:(value:unknown)=>void=()=>{};mock.request.mockReturnValueOnce(new Promise(done=>{resolve=done;}));const writing=m.value.write(body);useSession().clear();resolve({intent});await writing;expect(m.done).not.toHaveBeenCalled();});

it('KEY-09 R1 旧持久回执缺新增字段仍可安全恢复，取消记录不会因此获得重派权限',async()=>{
 login('FRONT_DESK');const historical:Record<string,unknown>={...intent,state:'CANCELLED',completedAt:null,completionKind:null};
 delete historical['previousIntentId'];delete historical['replacementIntentId'];delete historical['retryable'];
 const persisted={state:'COMPLETED',status:200,body:{intent:historical}};
 const receipt=RoomCheckoutOperationReceiptSchema.parse(persisted);expect(receipt).toMatchObject({body:{intent:{state:'CANCELLED',previousIntentId:null,replacementIntentId:null,retryable:false}}});
 storage.set('hms:reservation-operation:'+actor+':room-lock-checkout:'+id,id);const refreshed=model();mock.request.mockResolvedValueOnce(receipt);await refreshed.value.operation.reconcile();
 expect(refreshed.done).toHaveBeenCalledWith(expect.objectContaining({state:'CANCELLED',previousIntentId:null,replacementIntentId:null,retryable:false}));expect(mock.request).toHaveBeenCalledTimes(1);expect(mock.request.mock.calls[0]?.[0]).toBe('/api/rooms/checkout-operations/'+id);expect(refreshed.value.operation.pendingKey.value).toBeNull();
});
