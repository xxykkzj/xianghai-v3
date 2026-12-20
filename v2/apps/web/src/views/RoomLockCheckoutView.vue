<script setup lang="ts">
import { roomLabel } from '../ledger/form';
import PageHeader from '../components/ui/PageHeader.vue';
import {computed,onBeforeUnmount,onMounted,ref,watch} from 'vue';
import {useRoute} from 'vue-router';
import {BuildingsResponseSchema,DesksResponseSchema,DevicesResponseSchema,IdSchema,RoomResponseSchema,RoomCheckoutPreviewSchema,RoomCheckoutsResponseSchema} from '@hms/contracts';
import {RequestFailure} from '../api';
import {useSession} from '../stores/session';
import {useLatestRead} from '../integrations/read';
import {useRoomCheckoutOperation} from '../stays/room-checkout-operation';
import {canConfirmRoomCheckout,canDispatchRoomCheckout,prepareRoomCheckout,prepareRoomCheckoutDispatch,roomCheckoutLabels,staleRoomCheckout,changedRoomCheckoutImpact,type RoomCheckoutIntent} from '../stays/room-checkout';
import {displayInstant} from '../stays/time';
import RoomCheckoutImpactNotice from '../components/stays/RoomCheckoutImpactNotice.vue';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
import OutcomeNotice from '../components/OutcomeNotice.vue';
const route=useRoute(),session=useSession(),roomId=IdSchema.safeParse(route.params['roomId']);
const id=roomId.success?roomId.data:'';
const preview=useLatestRead(RoomCheckoutPreviewSchema),intents=useLatestRead(RoomCheckoutsResponseSchema),room=useLatestRead(RoomResponseSchema),desks=useLatestRead(DesksResponseSchema),devices=useLatestRead(DevicesResponseSchema),buildings=useLatestRead(BuildingsResponseSchema);
const readers=[preview,intents,room,desks,devices,buildings];
const confirmed=ref(false),reason=ref(''),deskId=ref(''),dispatchConfirmed=ref(false),selectedIntentId=ref(''),notice=ref(''),formFailure=ref<RequestFailure|null>(null);
function resetConfirmation(){confirmed.value=false;dispatchConfirmed.value=false;reason.value='';}
const model=useRoomCheckoutOperation(id,async intent=>{resetConfirmation();selectedIntentId.value='';notice.value=intent.completionKind==='MANUAL'?'已记录整房门锁退房，相关卡片处理结果已留痕。':'已确认待办提交，请刷新查看设备实际结果。';if(document.visibilityState!=='hidden')await refresh();});
const facts=computed(()=>preview.value.value);
const loading=computed(()=>readers.some(reader=>reader.loading.value));
const readFailures=computed(()=>readers.map(reader=>reader.failure.value).filter((failure):failure is RequestFailure=>failure!==null));
const ready=computed(()=>id!==''&&!loading.value&&!readFailures.value.length&&!!facts.value&&!!intents.value.value&&!!room.value.value);
const blocked=computed(()=>!ready.value||model.operation.blocked.value);
const availableDesks=computed(()=>(desks.value.value?.desks??[]).filter(desk=>desk.active&&desk.staffIds.includes(session.session?.staff.id??'')&&desk.buildingIds.includes(room.value.value?.room.buildingId??'')));
const usableDesk=computed(()=>availableDesks.value.some(desk=>desk.id===deskId.value)&&(devices.value.value?.devices??[]).some(device=>device.deskId===deskId.value&&device.state==='ACTIVE'&&device.online&&device.adapterState==='READY'));
const selectedIntent=computed(()=>intents.value.value?.intents.find(intent=>intent.id===selectedIntentId.value)??null);
const executionBlocked=computed(()=>facts.value?.blocked||(intents.value.value?.intents??[]).some(intent=>['CLAIMED','UNKNOWN'].includes(intent.state)));
const deviceMode=computed(()=>buildings.value.value?.buildings.find(building=>building.id===room.value.value?.room.buildingId)?.keyMode==='DEVICE');
const canManuallyConfirm=computed(()=>facts.value&&canConfirmRoomCheckout(facts.value)&&!executionBlocked.value);
function dispatchAllowed(intent:RoomCheckoutIntent){return !!facts.value&&deviceMode.value&&!executionBlocked.value&&canDispatchRoomCheckout(facts.value,intent);}
async function refresh(){
 resetConfirmation();formFailure.value=null;
 if(!id)return;
 await Promise.all([preview.load('/api/rooms/'+id+'/lock-checkout-preview'),intents.load('/api/rooms/'+id+'/checkout-intents'),room.load('/api/rooms/'+id),buildings.load('/api/buildings'),...(session.has('devices.commands')?[desks.load('/api/desks'),devices.load('/api/devices')]:[])]);
}
async function confirmManual(){
 if(blocked.value||!facts.value||!canManuallyConfirm.value)return;
 formFailure.value=null;notice.value='';
 try{await model.write(prepareRoomCheckout(facts.value,confirmed.value,reason.value));}
 catch(error:unknown){formFailure.value=new RequestFailure('rejected','VALIDATION_ERROR',error instanceof Error&&!('issues'in error)?error.message:'请填写处理原因并明确确认已实际完成整房退房。');}
}
function chooseIntent(intent:RoomCheckoutIntent){selectedIntentId.value=intent.id;deskId.value='';dispatchConfirmed.value=false;}
async function dispatch(){
 if(blocked.value||!facts.value||!selectedIntent.value||!usableDesk.value||!dispatchAllowed(selectedIntent.value))return;
 formFailure.value=null;notice.value='';
 try{await model.write(prepareRoomCheckoutDispatch(facts.value,selectedIntent.value,deskId.value,dispatchConfirmed.value),selectedIntent.value.id);}
 catch(error:unknown){formFailure.value=new RequestFailure('rejected','VALIDATION_ERROR',error instanceof Error&&!('issues'in error)?error.message:'请核对待办和桌位后明确确认。');}
}
watch(()=>model.operation.failure.value,error=>{
 if(changedRoomCheckoutImpact(error,id)){
  resetConfirmation();selectedIntentId.value='';notice.value='整房退房影响的卡片已变化，请重新核对最新记录并明确确认。';void refresh();return;
 }
 const latest=staleRoomCheckout(error,id);
 if(!latest)return;
 resetConfirmation();preview.value.value=latest;selectedIntentId.value='';notice.value='房间或卡片资料已变化，请重新核对下面的最新记录后确认。';
});
watch(()=>[deskId.value,selectedIntentId.value],()=>{dispatchConfirmed.value=false;});
watch(()=>facts.value?.snapshot,(value,old)=>{if(value!==old)resetConfirmation();});
function visibility(){resetConfirmation();if(document.visibilityState==='hidden'){for(const reader of readers){reader.invalidate();reader.value.value=null;}}else if(!model.operation.blocked.value)void refresh();}
onMounted(()=>{void refresh();document.addEventListener('visibilitychange',visibility);});
onBeforeUnmount(()=>{document.removeEventListener('visibilitychange',visibility);resetConfirmation();});
</script>
<template><section class="room-lock-checkout">
<PageHeader title="房间门锁核对与待办" description="整房门锁退房影响本房所有卡，请逐项核对。" help="这里核对这间房所有订单的卡。整房门锁退房会使这间房的所有卡失效；逐张收卡或注销请回房卡清单办理。"><template #actions><RouterLink to="/key-cards">逐张房卡清单</RouterLink></template></PageHeader>

<p v-if="!id" class="verification-note" role="alert">房间入口无效，请从房态或房卡清单重新进入。</p>
<ProtectedOperationNotice :operation="model.operation"/>
<OutcomeNotice v-for="(failure,index) in readFailures" :key="index" :failure="failure"/><OutcomeNotice v-if="formFailure" :failure="formFailure"/>
<p v-if="notice" role="status" class="verification-note">{{notice}}</p>
<el-button :disabled="loading||model.operation.blocked.value||!id" @click="refresh">刷新整房记录</el-button>
<p v-if="loading" role="status">正在核对房间、房卡与设备待办…</p>
<template v-if="facts">
<section class="inventory-panel"><h2>房间 {{roomLabel(facts)}}</h2>
<p v-if="facts.occupied" class="verification-note" role="alert">这间房仍有人在住，不能办理整房门锁退房。请仅逐张处理需要收回的卡。</p>
<p v-else-if="executionBlocked" class="verification-note" role="alert">此房间的设备操作正在执行或结果尚未确认，不能确认整房退房；请先核对实际设备结果。</p>
<p v-else>后台当前未发现实际在住人员。提交时还会重新核对房间和卡片记录。</p>
<RoomCheckoutImpactNotice :impact="facts.impact"/><h3>未处理的登记卡 · {{facts.cards.length}} 张</h3><p v-if="!facts.cards.length">没有未处理的登记卡。</p>
<article v-for="card in facts.cards" :key="card.id" class="card-row" :data-testid="'room-checkout-card-'+card.id">
<p>卡面号：{{card.printedCardNumber??'未记录'}} · {{card.state==='LOST'?'遗失':'已发未收回'}}</p>
<p>芯片序列号：{{card.chipSerial??'未记录'}}；卡面号与芯片序列号独立记录。</p>
<p>有效期 {{displayInstant(card.validFrom)}} 至 {{displayInstant(card.validUntil)}}</p>
</article>
<h3>已写入但尚未绑定的实物卡 · {{facts.unboundCards.length}} 张</h3>
<article v-for="card in facts.unboundCards" :key="card.commandId+':'+card.ordinal" class="card-row"><p>芯片序列号：{{card.chipSerial}}</p><p>有效期 {{displayInstant(card.validFrom)}} 至 {{displayInstant(card.validUntil)}}</p><p>该实物写入结果仍须核对，不能当作未制卡。</p></article>
<p v-if="!facts.unboundCards.length">没有待核对的未绑定实物卡记录。</p>
<p v-if="facts.unresolvedIssueCommandIds.length" class="verification-note">仍有 {{facts.unresolvedIssueCommandIds.length}} 项制卡执行或未知结果；不能据此判断整批失败，也不能直接重发。</p>
</section>
<section v-if="canManuallyConfirm&&session.has('reservations.manage')" class="inventory-panel">
<h2>登记已在必达完成整房退房</h2><p>请先在必达软件对上述房间实际办理退房，再完成这里的登记。此按钮仅记录确认，不调用发卡器。</p>
<fieldset :disabled="blocked"><label>整房处理原因<input v-model="reason" maxlength="500" autocomplete="off"/></label><label class="checkbox-label"><input v-model="confirmed" type="checkbox" aria-label="已核对上述房间和全部卡片，并已在必达软件实际完成这间房的整房退房"/>已核对上述房间和全部卡片，并已在必达软件实际完成这间房的整房退房，已核对上述其他住宿和未绑定实物卡的影响</label><el-button type="primary" :disabled="!confirmed||!reason.trim()" @click="confirmManual">确认登记整房门锁退房</el-button></fieldset>
</section>
<section class="inventory-panel"><h2>设备整房退房待办</h2><p>没有选择桌位或设备离线时，实际离店仍可完成，设备处理留在这里。失败或结果未知的待办不会自动重发。</p>
<p v-if="!intents.value.value?.intents.length">暂无设备整房退房待办。</p>
<article v-for="intent in intents.value.value?.intents" :key="intent.id" class="card-row" :data-testid="'room-checkout-intent-'+intent.id"><h3>{{roomCheckoutLabels[intent.state]}}</h3><p>{{intent.occurrenceKind==='BACKFILL'?'历史补记':'当时实际离店'}} · {{displayInstant(intent.createdAt)}}</p><p v-if="intent.completedAt">完成于 {{displayInstant(intent.completedAt)}} · {{intent.completionKind==='MANUAL'?'人工确认必达已处理':'设备已回报并入账'}}</p>
<p v-if="intent.retryable" class="verification-note">执行前发现房卡影响已变化，原命令已取消且不会执行。请重新核对当前影响并确认后建立新待办。</p><p v-if="intent.replacementIntentId">此取消记录已有后续待办，不能再次派发。</p><p v-if="intent.previousIntentId">本待办来自重新核对后的明确确认，原取消记录保持不变。</p>
<p v-if="intent.state==='UNKNOWN'||intent.state==='FAILED'" class="verification-note">请核对前台设备与实体处理结果；这里不提供重发按钮。</p>
<el-button v-if="session.has('devices.commands')&&dispatchAllowed(intent)" :disabled="blocked" @click="chooseIntent(intent)">{{intent.retryable?'重新核对并新建待办':'为此待办选择桌位'}}</el-button>
</article>
<fieldset v-if="selectedIntent&&dispatchAllowed(selectedIntent)&&session.has('devices.commands')" :disabled="blocked"><legend>明确提交一次设备整房退房</legend><label>整房退房桌位<select v-model="deskId" aria-label="整房退房桌位"><option value="">请选择负责此楼栋的桌位</option><option v-for="desk in availableDesks" :key="desk.id" :value="desk.id">{{desk.name}}</option></select></label><p v-if="!availableDesks.length">没有分配给当前员工且负责此楼栋的桌位，请联系管理员。</p><p v-else-if="deskId&&!usableDesk" class="verification-note">桌位设备尚未确认在线就绪，请恢复桥接后刷新。</p><label class="checkbox-label"><input v-model="dispatchConfirmed" type="checkbox" aria-label="已核对房间无人在住及选定桌位，确认提交一次整房门锁退房"/>已核对房间无人在住及选定桌位，确认提交一次整房门锁退房，使包括上述其他住宿和未绑定实物卡在内的本房全部卡片失效</label><el-button type="primary" :disabled="!dispatchConfirmed||!usableDesk" @click="dispatch">提交设备整房退房</el-button></fieldset>
</section>
</template>
</section></template>
<style scoped>.room-lock-checkout,.inventory-panel{min-width:0}p,h1,h2,h3,label{overflow-wrap:anywhere}.card-row{border-top:1px solid var(--border,#ddd);padding:1rem 0}label{display:flex;flex-direction:column;gap:.4rem;margin:1rem 0}.checkbox-label{flex-direction:row;align-items:flex-start}input,select{max-width:100%;box-sizing:border-box}</style>
