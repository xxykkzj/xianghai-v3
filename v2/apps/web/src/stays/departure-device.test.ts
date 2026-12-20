import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {effectScope} from 'vue';
import {createPinia,setActivePinia} from 'pinia';
import {capabilitiesForRoles,SessionResponseSchema} from '@hms/contracts';
import {RequestFailure} from '../api';
import {useSession} from '../stores/session';
import {useDepartureDevicePreview} from './departure-device';
const mock=vi.hoisted(()=>({request:vi.fn()}));vi.mock('../api',async original=>({...await original<typeof import('../api')>(),request:mock.request}));
const actor='00000000-0000-4000-8000-000000000001',room='00000000-0000-4000-8000-000000000002',desk='00000000-0000-4000-8000-000000000003',other='00000000-0000-4000-8000-000000000004';
const input={operation:'CHECK_OUT',expectedVersion:3,selections:[{scope:'ROOM',stayId:actor,expectedStayVersion:4}],occurrence:{kind:'NOW'}};
const candidate={roomId:room,roomNumber:'合成离店房',buildingName:'合成东楼',buildingId:actor,impact:{snapshot:'a'.repeat(64),otherStayCardCount:1,unboundCardCount:2}},own={id:desk,version:1,name:'合成桌位',active:true,buildingIds:[actor],staffIds:[actor]};
const scopes:ReturnType<typeof effectScope>[]=[];
function model(){const scope=effectScope();scopes.push(scope);return scope.run(()=>useDepartureDevicePreview())!;}
beforeEach(()=>{setActivePinia(createPinia());useSession().acceptLogin(SessionResponseSchema.parse({staff:{id:actor,name:'合成前台',status:'ACTIVE'},roles:['FRONT_DESK'],capabilities:capabilitiesForRoles(['FRONT_DESK']),csrfToken:'T'.repeat(43)}),useSession().epoch);mock.request.mockReset();mock.request.mockImplementation(async(url:string)=>url.endsWith('/departure-device-preview')?{rooms:[candidate]}:url==='/api/desks'?{desks:[own,{...own,id:other,staffIds:[other]}]}:{devices:[]});});
afterEach(()=>{scopes.splice(0).forEach(s=>s.stop());});
it('KEY-09 仅后台候选房可选本人桌位，默认不发、选择后还须明确确认，离线仍可保留安排',async()=>{const m=model();await m.load(actor,input);expect(m.rooms.value).toEqual([candidate]);expect(m.desksFor(room)).toEqual([own]);expect(m.selections.value).toEqual([]);m.choose(room,desk);expect(m.selections.value).toEqual([]);m.confirm(room,true);expect(m.selections.value).toEqual([{roomId:room,deskId:desk,impactConfirmation:{snapshot:candidate.impact.snapshot,confirmed:true}}]);expect(m.online(desk)).toBe(false);m.choose(room,other);m.confirm(room,true);expect(m.selections.value).toEqual([]);expect(mock.request.mock.calls[0]?.[2]).toMatchObject({method:'POST',body:input,csrfToken:'T'.repeat(43)});});
it('KEY-09 BACKFILL与空选择不请求预览，清除旧桌位；没有候选时不读取桌位',async()=>{const m=model();await m.load(actor,input);m.choose(room,desk);m.confirm(room,true);mock.request.mockClear();await m.load(actor,{...input,occurrence:{kind:'BACKFILL',occurredAt:'2026-10-01T00:00:00Z',reason:'合成历史补记'}});expect(m.selections.value).toEqual([]);expect(mock.request).not.toHaveBeenCalled();await m.load(actor,{...input,selections:[]});expect(mock.request).not.toHaveBeenCalled();mock.request.mockResolvedValue({rooms:[]});await m.load(actor,input);expect(mock.request).toHaveBeenCalledTimes(1);expect(m.rooms.value).toEqual([]);});
it('KEY-09 改选择后迟到预览不能恢复旧房和旧桌位',async()=>{const m=model();let resolve:(v:unknown)=>void=()=>{};mock.request.mockReturnValueOnce(new Promise(done=>{resolve=done;}));const old=m.load(actor,input);mock.request.mockResolvedValueOnce({rooms:[]});await m.load(actor,{...input,selections:[{scope:'ROOM',stayId:other,expectedStayVersion:1}]});resolve({rooms:[candidate]});await old;expect(m.rooms.value).toEqual([]);expect(m.selections.value).toEqual([]);});
it('KEY-09 预览网络失败不制造设备安排，也不制造业务提交回执',async()=>{const m=model();mock.request.mockRejectedValue(new RequestFailure('unknown','CONNECTION_INTERRUPTED','合成预览断网'));await m.load(actor,input);expect(m.failure.value?.code).toBe('CONNECTION_INTERRUPTED');expect(m.selections.value).toEqual([]);expect(m.loading.value).toBe(false);});
it('DEV-05 撤权或离开作用域后的迟到结果不得重新出现',async()=>{const m=model();let resolve:(v:unknown)=>void=()=>{};mock.request.mockReturnValueOnce(new Promise(done=>{resolve=done;}));const pending=m.load(actor,input);useSession().clear();resolve({rooms:[candidate]});await pending;expect(m.rooms.value).toEqual([]);expect(m.selections.value).toEqual([]);expect(mock.request).toHaveBeenCalledTimes(1);});

it('KEY-09 R1 卡数相同但快照变化也清除旧确认，重看后才携带新快照',async()=>{
 const m=model();await m.load(actor,input);m.choose(room,desk);m.confirm(room,true);
 const impact={...candidate.impact,snapshot:'b'.repeat(64)};
 m.rejectImpact(new RequestFailure('rejected','ROOM_CHECKOUT_CONFIRMATION_STALE','合成卡片变化',undefined,409,{roomId:room,impact}));
 expect(m.confirmed.value[room]).toBe(false);expect(m.selections.value).toEqual([]);expect(m.rooms.value[0]?.impact).toEqual(impact);
 m.confirm(room,true);expect(m.selections.value).toEqual([{roomId:room,deskId:desk,impactConfirmation:{snapshot:impact.snapshot,confirmed:true}}]);
 await m.load(actor,input);expect(m.selections.value).toEqual([]);expect(m.confirmed.value[room]).toBeUndefined();
});
it('KEY-09 R1 零影响仍带已确认快照，其他房间与未知结果不能替换影响',async()=>{
 const empty={...candidate,impact:{snapshot:'c'.repeat(64),otherStayCardCount:0,unboundCardCount:0}};
 mock.request.mockResolvedValueOnce({rooms:[empty]});const m=model();await m.load(actor,input);m.choose(room,desk);m.confirm(room,true);
 const expected=[{roomId:room,deskId:desk,impactConfirmation:{snapshot:empty.impact.snapshot,confirmed:true}}];expect(m.selections.value).toEqual(expected);
 m.rejectImpact(new RequestFailure('rejected','ROOM_CHECKOUT_CONFIRMATION_STALE','其他房间',undefined,409,{roomId:other,impact:candidate.impact}));
 m.rejectImpact(new RequestFailure('unknown','ROOM_CHECKOUT_CONFIRMATION_STALE','未确认',undefined,409,{roomId:room,impact:candidate.impact}));
 expect(m.selections.value).toEqual(expected);
});
