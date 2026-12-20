<script setup lang="ts">
import { roomLabel } from '../ledger/form';
import PageHeader from '../components/ui/PageHeader.vue';
import {computed,onBeforeUnmount,onMounted,reactive,ref,shallowRef,watch} from 'vue';
import {useRoute,useRouter} from 'vue-router';
import {DesksResponseSchema,DevicesResponseSchema,IdSchema,KeyCardsResponseSchema,ReservationResponseSchema,RoomResponseSchema,type Device,type DeviceDesk,type KeyCard} from '@hms/contracts';
import {request,RequestFailure,toFailure} from '../api';
import {useDeviceCommandOperation} from '../devices/command-operation';
import {useSession} from '../stores/session';
import {emptyCommandDraft,prepareCommand,type CommandTarget} from '../devices/command-form';
import {commandKindLabels} from '../devices/command-presentation';
import {displayInstant} from '../stays/time';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
import OutcomeNotice from '../components/OutcomeNotice.vue';
import CardIdentity from '../components/stays/CardIdentity.vue';
const route=useRoute(),router=useRouter(),form=reactive(emptyCommandDraft()),session=useSession();
const target=shallowRef<CommandTarget|null>(null),card=shallowRef<KeyCard|null>(null),desks=ref<DeviceDesk[]>([]),devices=ref<Device[]>([]);
const buildingId=ref<string|null>(null),roomText=ref(''),period=ref(''),reservationId=ref<string|null>(null),loading=ref(false),failure=shallowRef<RequestFailure|null>(null);
let sequence=0,controller:AbortController|null=null,alive=true;
const model=useDeviceCommandOperation('create',async command=>{await router.replace('/device-commands/'+command.id);});
const availableDesks=computed(()=>desks.value.filter(desk=>desk.active&&desk.staffIds.includes(session.session?.staff.id??'')&&(!buildingId.value||desk.buildingIds.includes(buildingId.value))));
const usableDesk=computed(()=>availableDesks.value.find(desk=>desk.id===form.deskId)&&devices.value.some(device=>device.deskId===form.deskId&&device.state==='ACTIVE'&&device.online&&device.adapterState==='READY'));
const blocked=computed(()=>loading.value||model.operation.blocked.value||!target.value||!!failure.value);
async function load(){
 const current=++sequence;controller?.abort();controller=new AbortController();const signal=controller.signal;loading.value=true;failure.value=null;target.value=null;card.value=null;roomText.value='';period.value='';reservationId.value=null;buildingId.value=null;form.confirmed=false;
 try{
  const [deskData,deviceData]=await Promise.all([request('/api/desks',DesksResponseSchema,{signal}),request('/api/devices',DevicesResponseSchema,{signal})]);
  let selected:CommandTarget={kind:'READ'},identity:KeyCard|null=null,building:string|null=null,label='',dates='',reservation:string|null=null;
  const kind=route.query['kind']??'READ';
  if(kind==='ISSUE'){
   reservation=IdSchema.parse(route.query['reservationId']);const stayId=IdSchema.parse(route.query['stayId']);
   const order=(await request('/api/reservations/'+reservation,ReservationResponseSchema,{signal})).reservation,stay=order.stays.find(row=>row.id===stayId);
   if(!stay||stay.cardSafety?.keyMode!=='DEVICE'||!['RESERVED','IN_HOUSE'].includes(stay.status))throw new RequestFailure('rejected','CARD_MODE_UNAVAILABLE','此住宿段当前不能使用设备制卡，请核对最新住宿和楼栋模式。');
   const room=(await request('/api/rooms/'+stay.roomId,RoomResponseSchema,{signal})).room;
   selected={kind:'ISSUE',roomStayId:stay.id,expectedStayVersion:stay.version};building=room.buildingId;label=roomLabel(stay);dates=stay.during.from+' 至 '+stay.during.to;
  }else if(kind==='DISABLE'){
   const stayId=IdSchema.parse(route.query['stayId']),cardId=IdSchema.parse(route.query['cardId']);
   identity=(await request('/api/key-cards?stayId='+stayId,KeyCardsResponseSchema,{signal})).cards.find(row=>row.id===cardId)??null;
   if(!identity||identity.chipSerial===null||!['ISSUED','LOST'].includes(identity.state))throw new RequestFailure('rejected','COMMAND_TARGET_CHANGED','这张卡当前没有可核对的芯片号或已处理，请刷新房卡清单。');
   const room=(await request('/api/rooms/'+identity.roomId,RoomResponseSchema,{signal})).room;
   selected={kind:'DISABLE',keyCardId:identity.id,expectedCardVersion:identity.version};building=room.buildingId;label=roomLabel(identity);reservation=identity.reservationId;
  }else if(kind!=='READ')throw new Error('Invalid command kind');
  if(!alive||current!==sequence)return;
  desks.value=deskData.desks;devices.value=deviceData.devices;target.value=selected;card.value=identity;buildingId.value=building;roomText.value=label;period.value=dates;reservationId.value=reservation;
  const requested=route.query['deskId'];form.deskId=typeof requested==='string'&&availableDesks.value.some(desk=>desk.id===requested)?requested:'';
 }catch(error:unknown){if(alive&&current===sequence)failure.value=error instanceof RequestFailure?error:new RequestFailure('rejected','VALIDATION_ERROR','操作入口资料不完整，请从设备页、住宿段或房卡清单重新进入。');}
 finally{if(alive&&current===sequence)loading.value=false;}
}
async function submit(){if(blocked.value||!target.value||!usableDesk.value)return;model.failure.value=null;try{await model.write(prepareCommand(target.value,form));}catch(error:unknown){model.failure.value=error instanceof Error&& !('issues'in error)?new RequestFailure('rejected','VALIDATION_ERROR',error.message):toFailure(error);}}
watch(()=>[form.deskId,form.amount],()=>{form.confirmed=false;});
watch(()=>route.fullPath,()=>{Object.assign(form,emptyCommandDraft());void load();});
function visibility(){form.confirmed=false;model.clear();if(document.visibilityState==='hidden'){card.value=null;target.value=null;}else void load();}
onMounted(()=>{void load();document.addEventListener('visibilitychange',visibility);});onBeforeUnmount(()=>{document.removeEventListener('visibilitychange',visibility);alive=false;++sequence;controller?.abort();card.value=null;target.value=null;});
</script>
<template><section class="command-create">
<PageHeader :title="target?commandKindLabels[target.kind]:'设备操作'" description="请在选定桌位的前台电脑准备实体卡。提交仅表示命令已建立，实际结果须等待设备回报。"><template #actions><RouterLink to="/devices">设备与桌位</RouterLink></template></PageHeader>
<ProtectedOperationNotice :operation="model.operation"/><OutcomeNotice v-if="failure" :failure="failure"/><OutcomeNotice v-if="model.failure.value" :failure="model.failure.value"/>
<RouterLink v-if="model.latest.value" :to="'/device-commands/'+model.latest.value.id">打开已确认的命令结果</RouterLink>

<el-button :disabled="model.operation.blocked.value||loading" @click="load">刷新操作对象与桌位</el-button>
<section v-if="target" class="inventory-panel"><h2>本次核对</h2><p v-if="roomText">房间 {{roomText}}<span v-if="period"> · 计划 {{period}}</span></p>
<RouterLink v-if="reservationId" :to="'/reservations/'+reservationId">查看原住宿段</RouterLink>
<CardIdentity v-if="card" :card="card"/><p v-if="card">当前卡仍有效至 {{displayInstant(card.validUntil)}}；芯片序列号须与发卡器上的实物一致。</p>
<p v-if="target.kind==='ISSUE'">有效期由系统按此住宿的到离日期和寺院配置的截止时刻计算；未配置时拒绝发卡。首次整批新制，后续补发增制；两者都不会使旧卡失效。</p>
<p v-if="target.kind==='ISSUE'">一次可制多张，请在发卡器上逐张换卡。部分写入会逐张保留结果，仅在核对后另行补发所需数量。</p>
<p v-if="target.kind==='READ'">请把要核对的卡放在发卡器上。读卡不会发新卡，也不会自动补登记或重发。</p>
<p v-if="target.kind==='DISABLE'" class="verification-note">只注销放在发卡器上的这一张卡。同房其他卡保持不变；设备成功且住宿记录确认后才记为已收回。</p>
<fieldset :disabled="blocked"><label>操作桌位<select v-model="form.deskId" aria-label="操作桌位"><option value="">请选择已配对的桌位</option><option v-for="desk in availableDesks" :key="desk.id" :value="desk.id">{{desk.name}}</option></select></label>
<p v-if="!availableDesks.length">没有可用桌位，请联系管理员核对员工和楼栋分配。</p><p v-else-if="form.deskId&&!usableDesk" class="verification-note">此桌位尚未确认在线且适配器就绪，请检查桥接程序后刷新。</p>
<label v-if="target.kind==='ISSUE'">制卡数量<input v-model="form.amount" inputmode="numeric" maxlength="3" autocomplete="off" /></label>
<label class="checkbox-label"><input v-model="form.confirmed" type="checkbox"/>已核对桌位、{{target.kind==='ISSUE'?'房间和本次制卡数量':target.kind==='DISABLE'?'这张卡及逐张注销范围':'待读取的实体卡'}}，确认发送本次操作</label>
<el-button type="primary" :disabled="!form.confirmed||!usableDesk" @click="submit">{{target.kind==='ISSUE'?'提交制卡命令':target.kind==='DISABLE'?'提交逐张注销命令':'提交读卡命令'}}</el-button></fieldset></section>
</section></template>
<style scoped>.command-create,.inventory-panel{min-width:0}p,h1,h2,label{overflow-wrap:anywhere}label{display:flex;flex-direction:column;gap:.4rem;margin:1rem 0}.checkbox-label{flex-direction:row;align-items:flex-start}input,select{max-width:100%;box-sizing:border-box}</style>
