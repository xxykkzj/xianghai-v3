import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {effectScope} from 'vue';
import {createPinia,setActivePinia} from 'pinia';
import {capabilitiesForRoles,DeviceMovePreparationSchema,MoveStaySchema,SessionResponseSchema,type Role} from '@hms/contracts';
import {useSession} from '../stores/session';
import {RequestFailure} from '../api';
import {useDeviceMoveOperation} from './move-operation';
const mock=vi.hoisted(()=>({request:vi.fn()}));
vi.mock('../api',async original=>({...await original<typeof import('../api')>(),request:mock.request}));
const actor='00000000-0000-4000-8000-000000000001',id='00000000-0000-4000-8000-000000000002';
const move=MoveStaySchema.parse({scope:'ROOM',expectedVersion:4,expectedStayVersion:7,targetStayId:id,targetRoomId:id,targetRoomVersion:2,allocationMode:'EXCLUSIVE',reason:'合成目标房制卡',occurrence:{kind:'NOW'},targetManualCards:[]});
const preparation=DeviceMovePreparationSchema.parse({id,reservationId:id,sourceStayId:id,sourceRoomId:id,targetStayId:id,targetRoomId:id,deskId:id,move,commandId:id,readyCardCount:0,unverifiedCardCount:1,canReissue:false,canCommit:false,consumedAt:null,currentTargetStayVersion:null,targetError:null,commands:[{id,state:'PENDING',amount:1,confirmedCardCount:0,unverifiedCardCount:1,allowedReissue:false}],cards:[]});
const body={deskId:id,amount:1,move};
let storage:Map<string,string>,written:string[];const scopes:ReturnType<typeof effectScope>[]=[];
function login(role:Role){const session=useSession();session.acceptLogin(SessionResponseSchema.parse({staff:{id:actor,name:'合成员工',status:'ACTIVE'},roles:[role],capabilities:capabilitiesForRoles([role]),csrfToken:'T'.repeat(43)}),session.epoch);}
function model(){const scope=effectScope();scopes.push(scope);const done=vi.fn(async()=>{});return{done,value:scope.run(()=>useDeviceMoveOperation('unit',done))!};}
beforeEach(()=>{setActivePinia(createPinia());storage=new Map();written=[];mock.request.mockReset();vi.stubGlobal('sessionStorage',{getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>{storage.set(key,value);written.push(value);},removeItem:(key:string)=>storage.delete(key)});});
afterEach(()=>{scopes.splice(0).forEach(scope=>scope.stop());vi.unstubAllGlobals();});
it('KEY-08 无命令权限不得准备设备换房',async()=>{login('HOUSEKEEPING');const m=model();await m.value.write({kind:'PREPARE',reservationId:id,stayId:id},body);expect(mock.request).not.toHaveBeenCalled();});
it('KEY-08 准备丢响应以原UUID和原move重试，不自动完成MOVE，正文不进存储',async()=>{
 login('FRONT_DESK');const m=model();mock.request.mockRejectedValueOnce(new RequestFailure('unknown','CONNECTION_INTERRUPTED','合成断网')).mockResolvedValueOnce({preparation});await m.value.write({kind:'PREPARE',reservationId:id,stayId:id},body);await m.value.operation.reconcile();expect(mock.request.mock.calls[0]?.[2]).toEqual(mock.request.mock.calls[1]?.[2]);expect(mock.request.mock.calls.every(call=>String(call[0]).endsWith('/device-move-preparations'))).toBe(true);expect(written.every(value=>/^[a-f0-9-]{36}$/.test(value))).toBe(true);expect(written.join()).not.toContain('snapshot');expect(m.done).toHaveBeenCalledWith(preparation);
});
it('KEY-08 刷新准备页只查专用回执，不重造目标住宿或补发',async()=>{login('FRONT_DESK');storage.set('hms:reservation-operation:'+actor+':device-move:unit',id);const m=model();mock.request.mockResolvedValueOnce({state:'COMPLETED',status:201,body:{preparation}});await m.value.operation.reconcile();expect(mock.request.mock.calls).toHaveLength(1);expect(mock.request.mock.calls[0]?.[0]).toBe('/api/device-move-operations/'+id);expect(mock.request.mock.calls[0]?.[2]).toBeUndefined();expect(m.done).toHaveBeenCalledWith(preparation);});
it('KEY-05 准备核对使用独立路径与READ引用，不发送可伪造的芯片事实或顺带重发',async()=>{login('FRONT_DESK');const m=model();mock.request.mockResolvedValueOnce({preparation});const review={commandId:id,readCommandId:id,decision:'REGISTER_CARD',confirmedPhysicalReview:true,reason:'合成真实读卡后核对'};await m.value.write({kind:'RECONCILE',id},review);expect(mock.request.mock.calls).toHaveLength(1);expect(mock.request.mock.calls[0]?.[0]).toBe('/api/device-move-preparations/'+id+'/reconciliations');await expect(m.value.write({kind:'RECONCILE',id},{...review,chipSerial:'不允许填写'})).rejects.toThrow();expect(mock.request.mock.calls).toHaveLength(1);});
it('DEV-03 撤权后迟到的准备响应不能进入结果页',async()=>{login('FRONT_DESK');const m=model();let resolve:(value:unknown)=>void=()=>{};mock.request.mockReturnValueOnce(new Promise(done=>{resolve=done;}));const running=m.value.write({kind:'PREPARE',reservationId:id,stayId:id},body);useSession().clear();resolve({preparation});await running;expect(m.done).not.toHaveBeenCalled();});
