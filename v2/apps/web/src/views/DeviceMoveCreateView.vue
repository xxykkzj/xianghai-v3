<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import {computed,onBeforeUnmount,onMounted,reactive,ref,watch} from 'vue';
import {useRoute,useRouter} from 'vue-router';
import {DesksResponseSchema,DevicesResponseSchema,IdSchema,KeyCardsResponseSchema,ReservationResponseSchema,RoomResponseSchema} from '@hms/contracts';
import {useLatestRead} from '../integrations/read';
import {useSession} from '../stores/session';
import {RequestFailure} from '../api';
import {emptyCommandDraft} from '../devices/command-form';
import {prepareDeviceMoveInput} from '../devices/move-form';
import {useDeviceMoveOperation} from '../devices/move-operation';
import StayActionForm from '../components/stays/StayActionForm.vue';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
import OutcomeNotice from '../components/OutcomeNotice.vue';
const route=useRoute(),router=useRouter(),session=useSession(),draft=reactive(emptyCommandDraft());
const reservationId=IdSchema.safeParse(route.query['reservationId']),stayId=IdSchema.safeParse(route.query['stayId']);
const reservation=useLatestRead(ReservationResponseSchema),cards=useLatestRead(KeyCardsResponseSchema),source=useLatestRead(RoomResponseSchema),target=useLatestRead(RoomResponseSchema),desks=useLatestRead(DesksResponseSchema),devices=useLatestRead(DevicesResponseSchema);
const readers=[reservation,cards,source,target,desks,devices],problem=ref<RequestFailure|null>(null);
const stay=computed(()=>reservation.value.value?.reservation.stays.find(row=>stayId.success&&row.id===stayId.data)??null);
const model=useDeviceMoveOperation('create:'+String(route.query['reservationId'])+':'+String(route.query['stayId']),async preparation=>{await router.replace('/device-move-preparations/'+preparation.id);});
const failures=computed(()=>readers.map(reader=>reader.failure.value).filter((failure):failure is RequestFailure=>failure!==null));
const loading=computed(()=>readers.some(reader=>reader.loading.value));
const blocked=computed(()=>model.operation.blocked.value||loading.value||failures.value.length>0||!stay.value||stay.value.status!=='IN_HOUSE');
const availableDesks=computed(()=>(desks.value.value?.desks??[]).filter(desk=>desk.active&&desk.staffIds.includes(session.session?.staff.id??'')&&desk.buildingIds.includes(source.value.value?.room.buildingId??'')&&desk.buildingIds.includes(target.value.value?.room.buildingId??'')));
const usableDesk=computed(()=>availableDesks.value.some(desk=>desk.id===draft.deskId)&&(devices.value.value?.devices??[]).some(device=>device.deskId===draft.deskId&&device.online&&device.state==='ACTIVE'&&device.adapterState==='READY'));
async function refresh(){
 draft.confirmed=false;problem.value=null;
 if(!reservationId.success||!stayId.success){problem.value=new RequestFailure('rejected','VALIDATION_ERROR','换房入口不完整，请返回原住宿重新进入。');return;}
 await Promise.all([reservation.load('/api/reservations/'+reservationId.data),cards.load('/api/key-cards?reservationId='+reservationId.data),desks.load('/api/desks'),devices.load('/api/devices')]);
 if(stay.value?.status==='IN_HOUSE')await source.load('/api/rooms/'+stay.value.roomId);
 else problem.value=new RequestFailure('rejected','STAY_STATE_CONFLICT','原住宿当前不是在住状态，请返回订单核对。');
}
async function changeTarget(roomId:string|null){draft.confirmed=false;draft.deskId='';target.invalidate();target.value.value=null;if(roomId)await target.load('/api/rooms/'+roomId);}
async function prepare(move:unknown){
 if(blocked.value||!usableDesk.value||!reservationId.success||!stayId.success)return;
 problem.value=null;
 try{await model.write({kind:'PREPARE',reservationId:reservationId.data,stayId:stayId.data},prepareDeviceMoveInput(move,draft));}
 catch(error:unknown){problem.value=new RequestFailure('rejected','VALIDATION_ERROR',error instanceof Error&&!('issues'in error)?error.message:'请核对目标房、数量和换房原因。');}
}
watch(()=>[draft.deskId,draft.amount],()=>{draft.confirmed=false;});
function visibility(){draft.confirmed=false;if(document.visibilityState==='hidden'){for(const reader of readers){reader.invalidate();reader.value.value=null;}}else void refresh();}
onMounted(()=>{if(document.visibilityState!=='hidden')void refresh();document.addEventListener('visibilitychange',visibility);});onBeforeUnmount(()=>document.removeEventListener('visibilitychange',visibility));
</script>
<template><section class="device-move-create"><PageHeader title="准备新房卡" description="准备新房卡后仍须单独换房，并核对原卡。" help="准备新房卡不等于已换房。请核对原房未收回或遗失的卡，选择目标房及本次需要的卡数；实际制卡结果确认后，还需单独完成换房。原卡的真实有效期不变，换房后仍须收回或核对处理。"><template #actions><RouterLink v-if="reservationId.success" :to="'/reservations/'+reservationId.data">返回原住宿</RouterLink></template></PageHeader>

<ProtectedOperationNotice :operation="model.operation"/><OutcomeNotice v-for="(failure,index) in failures" :key="index" :failure="failure"/><OutcomeNotice v-if="problem" :failure="problem"/>
<el-button :disabled="model.operation.blocked.value||loading" @click="refresh">重新读取原住宿与桌位</el-button>
<StayActionForm v-if="reservation.value.value&&stay&&cards.value.value" :key="reservation.value.value.reservation.version+':'+stay.version" :reservation="reservation.value.value.reservation" :stay="stay" action="MOVE" :cards="cards.value.value.cards" :disabled="blocked" device-preparation-mode :device-submission-ready="draft.confirmed&&!!usableDesk" @target-change="changeTarget" @plan-change="draft.confirmed=false" @prepare-move="prepare" @close="router.push('/reservations/'+reservation.value.value.reservation.id)">
<template #device-controls><fieldset :disabled="blocked"><legend>目标房制卡安排</legend><label>换房制卡桌位<select v-model="draft.deskId" aria-label="换房制卡桌位"><option value="">请选择同时负责原房与目标房的桌位</option><option v-for="desk in availableDesks" :key="desk.id" :value="desk.id">{{desk.name}}</option></select></label><p v-if="target.value.value&&!availableDesks.length" class="verification-note">没有分配给当前员工且同时负责两栋楼的桌位，请联系管理员核对。</p><label>目标房制卡数量<input v-model="draft.amount" inputmode="numeric" maxlength="3" autocomplete="off"/></label><p v-if="draft.deskId&&!usableDesk" class="verification-note">所选桥接设备当前未确认在线就绪，请恢复后重新读取。</p><label class="checkbox-label"><input v-model="draft.confirmed" type="checkbox"/>已核对原住宿、目标房、办理范围、桌位和本次数量，确认仅准备目标房卡</label></fieldset></template>
</StayActionForm></section></template>
<style scoped>.device-move-create{min-width:0}p,label{overflow-wrap:anywhere}label{display:flex;flex-direction:column;gap:.4rem;margin:1rem 0}.checkbox-label{flex-direction:row;align-items:flex-start}input,select{max-width:100%;box-sizing:border-box}</style>
