import {computed,getCurrentScope,onScopeDispose,ref,shallowRef,watch} from 'vue';
import {DepartureDevicePreviewRequestSchema,DepartureDevicePreviewResponseSchema,DesksResponseSchema,DevicesResponseSchema,IdSchema,type RoomCheckoutDeskSelectionSchema,type DeviceDesk,type Device} from '@hms/contracts';
import {request,toFailure,type RequestFailure} from '../api';
import {useSession} from '../stores/session';
import {changedRoomCheckoutImpact} from './room-checkout';
type Room=ReturnType<typeof DepartureDevicePreviewResponseSchema.parse>['rooms'][number];
export type DepartureDeskSelection=ReturnType<typeof RoomCheckoutDeskSelectionSchema.parse>;
/** Optional device arrangements never turn a read failure or an offline encoder into a departure failure. */
export function useDepartureDevicePreview(){
 const session=useSession(),epoch=session.epoch,rooms=shallowRef<Room[]>([]),desks=shallowRef<DeviceDesk[]>([]),devices=shallowRef<Device[]>([]),loading=ref(false),failure=shallowRef<RequestFailure|null>(null),chosen=ref<Record<string,string>>({}),confirmed=ref<Record<string,boolean>>({});
 let sequence=0,alive=true,controller:AbortController|null=null;
 const active=(n:number)=>alive&&sequence===n&&epoch===session.epoch&&session.has('devices.commands');
 function clear(){++sequence;controller?.abort();loading.value=false;rooms.value=[];desks.value=[];devices.value=[];chosen.value={};confirmed.value={};failure.value=null;}
 function desksFor(roomId:string){const room=rooms.value.find(row=>row.roomId===roomId);return room?desks.value.filter(d=>d.active&&d.staffIds.includes(session.session?.staff.id??'')&&d.buildingIds.includes(room.buildingId)):[];}
 function choose(roomId:string,deskId:string){chosen.value={...chosen.value,[roomId]:desksFor(roomId).some(d=>d.id===deskId)?deskId:''};confirmed.value={...confirmed.value,[roomId]:false};}
 function confirm(roomId:string,value:boolean){confirmed.value={...confirmed.value,[roomId]:value&&desksFor(roomId).some(d=>d.id===chosen.value[roomId])};}
 const selections=computed<DepartureDeskSelection[]>(()=>epoch===session.epoch&&session.has('devices.commands')?rooms.value.flatMap(room=>confirmed.value[room.roomId]&&desksFor(room.roomId).some(d=>d.id===chosen.value[room.roomId])?[{roomId:room.roomId,deskId:chosen.value[room.roomId]!,impactConfirmation:{snapshot:room.impact.snapshot,confirmed:true as const}}]:[]):[]);
 function rejectImpact(error:RequestFailure|null|undefined){
  if(epoch!==session.epoch||!session.has('devices.commands'))return;
  rooms.value=rooms.value.map(room=>{const impact=changedRoomCheckoutImpact(error,room.roomId);if(!impact)return room;confirmed.value={...confirmed.value,[room.roomId]:false};return{...room,impact};});
 }
 function online(deskId:string){return devices.value.some(d=>d.deskId===deskId&&d.state==='ACTIVE'&&d.online&&d.adapterState==='READY');}
 async function load(reservationId:string,input:unknown){
  clear();const parsed=DepartureDevicePreviewRequestSchema.safeParse(input);
  if(!IdSchema.safeParse(reservationId).success||!parsed.success||parsed.data.occurrence.kind!=='NOW'||!session.has('devices.commands')||!session.session?.csrfToken||epoch!==session.epoch)return;
  const current=sequence;controller=new AbortController();const signal=controller.signal;loading.value=true;
  try{
   const response=await request('/api/reservations/'+reservationId+'/departure-device-preview',DepartureDevicePreviewResponseSchema,{method:'POST',body:parsed.data,csrfToken:session.session.csrfToken,idempotencyKey:crypto.randomUUID(),signal});
   if(!active(current))return;if(!response.rooms.length)return;
   const [deskData,deviceData]=await Promise.all([request('/api/desks',DesksResponseSchema,{signal}),request('/api/devices',DevicesResponseSchema,{signal})]);
   if(!active(current))return;rooms.value=response.rooms;desks.value=deskData.desks;devices.value=deviceData.devices;
  }catch(error:unknown){if(active(current)){failure.value=toFailure(error);if([401,403].includes(failure.value.httpStatus??0))await session.refresh();}}
  finally{if(active(current))loading.value=false;}
 }
 watch(()=>session.epoch,clear,{flush:'sync'});
 if(getCurrentScope())onScopeDispose(()=>{alive=false;clear();});
 return{rooms,loading,failure,chosen,confirmed,selections,load,clear,choose,confirm,rejectImpact,desksFor,online};
}
