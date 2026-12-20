<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import {computed,onBeforeUnmount,onMounted,ref,watch} from 'vue';
import {useRoute,useRouter} from 'vue-router';
import {DeviceMovePreparationResponseSchema,IdSchema,RoomResponseSchema,StaffDeviceCommandResponseSchema,StayOperationResponseSchema} from '@hms/contracts';
import {useLatestRead} from '../integrations/read';
import {useDeviceMoveOperation} from '../devices/move-operation';
import {useDeviceCommandOperation} from '../devices/command-operation';
import {prepareMoveReissue,preparedMoveCommit,prepareMoveReconciliation,prepareMoveRecovery} from '../devices/move-form';
import {useProtectedOperation} from '../reservations/operation';
import {useCardRiskConfirmation} from '../stays/card-risk';
import {RequestFailure} from '../api';
import {displayInstant} from '../stays/time';
import {commandStateLabels,isConfirmedNoCard} from '../devices/command-presentation';
import CommandResult from '../components/devices/CommandResult.vue';
import CardRiskConfirmationPanel from '../components/stays/CardRiskConfirmationPanel.vue';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
import OutcomeNotice from '../components/OutcomeNotice.vue';
import DepartureDevicePanel from '../components/stays/DepartureDevicePanel.vue';
import type {DepartureDeskSelection} from '../stays/departure-device';
const route=useRoute(),router=useRouter(),parsed=IdSchema.safeParse(route.params['id']),id=parsed.success?parsed.data:'';
const main=useLatestRead(DeviceMovePreparationResponseSchema),source=useLatestRead(RoomResponseSchema),target=useLatestRead(RoomResponseSchema),command=useLatestRead(StaffDeviceCommandResponseSchema),read=useLatestRead(StaffDeviceCommandResponseSchema);
const preparation=computed(()=>main.value.value?.preparation??null);
const deviceCheckouts=ref<DepartureDeskSelection[]>([]);
const departureInput=computed(()=>{const p=preparation.value;if(!p||p.consumedAt||p.targetError)return null;const move=p.move;return{operation:'MOVE',expectedVersion:move.expectedVersion,selections:[{scope:move.scope,stayId:p.sourceStayId,expectedStayVersion:move.expectedStayVersion,...(move.scope==='PEOPLE'?{occupantIds:move.occupantIds}:{})}],occurrence:move.occurrence};});
const selectedCommandId=computed(()=>{const selected=IdSchema.safeParse(route.query['command']);return selected.success?selected.data:preparation.value?.commandId??null;});
const selectedCommand=computed(()=>preparation.value?.commands.find(row=>row.id===selectedCommandId.value)??null);
const readId=computed(()=>{const selected=IdSchema.safeParse(route.query['read']);return selected.success?selected.data:null;});
const amount=ref('1'),reissueConfirmed=ref(false),finalConfirmed=ref(false),decision=ref<'REGISTER_CARD'|'ALLOW_REISSUE'>('REGISTER_CARD'),reason=ref(''),unverified=ref(''),reviewConfirmed=ref(false),problem=ref<RequestFailure|null>(null);
function clearConfirmations(){reissueConfirmed.value=false;finalConfirmed.value=false;reviewConfirmed.value=false;reason.value='';unverified.value='';}
const changes=useDeviceMoveOperation(id,async value=>{if(document.visibilityState!=='hidden')main.value.value={preparation:value};clearConfirmations();if(document.visibilityState!=='hidden')await refresh();});
const reading=useDeviceCommandOperation('move-read:'+id,async value=>{await router.replace({path:route.path,query:{command:selectedCommandId.value,read:value.id}});if(document.visibilityState!=='hidden')await loadRead();});
const final=useProtectedOperation('device-move-final:'+id,async body=>{StayOperationResponseSchema.parse(body);clearConfirmations();final.success.value='换房已确认，目标卡已关联新住宿段。原住宿与设备结果均保留。';if(document.visibilityState!=='hidden')await refresh();});
const risk=useCardRiskConfirmation(final);
const writeBlocked=computed(()=>changes.operation.blocked.value||reading.operation.blocked.value||final.blocked.value||risk.pending.value!==null);
const loading=computed(()=>[main,source,target,command,read].some(reader=>reader.loading.value));
const blocked=computed(()=>writeBlocked.value||loading.value||!preparation.value||!!main.failure.value);
// Keep a confirmed action stable through pointerdown/up; the write still rechecks current facts.
const confirmedAction=computed(()=>reissueConfirmed.value||finalConfirmed.value||reviewConfirmed.value);
const readResult=computed(()=>read.value.value?.command);
const readPending=computed(()=>readResult.value&&['PENDING','CLAIMED'].includes(readResult.value.state));
const successfulRead=computed(()=>readResult.value?.result?.kind==='READ'&&readResult.value.result.outcome==='SUCCESS'&&readResult.value.result.card!==null);
const noCardRead=computed(()=>isConfirmedNoCard(readResult.value));
const canReview=computed(()=>!!preparation.value&&(!preparation.value.consumedAt?!preparation.value.targetError:preparation.value.currentTargetStayVersion!==null)&&selectedCommand.value?.state==='UNKNOWN');
const freshRead=computed(()=>!preparation.value?.consumedAt||(!!readResult.value?.claimedAt&&Date.parse(readResult.value.claimedAt)>Date.parse(preparation.value.consumedAt)));
const validRead=computed(()=>canReview.value&&freshRead.value&&readResult.value?.deskId===preparation.value?.deskId&&(successfulRead.value||(!preparation.value?.consumedAt&&noCardRead.value)));
async function loadCommand(){if(selectedCommandId.value&&selectedCommand.value)await command.load('/api/device-commands/'+selectedCommandId.value);else{command.invalidate();command.value.value=null;}}
async function loadRead(){if(readId.value&&canReview.value)await read.load('/api/device-commands/'+readId.value);else{read.invalidate();read.value.value=null;}}
let refreshSequence=0;
function cancelReads(){++refreshSequence;for(const reader of [main,source,target,command,read])reader.invalidate();}
watch(confirmedAction,confirmed=>{if(confirmed)cancelReads();},{flush:'sync'});
async function refresh(){
 if(!id){problem.value=new RequestFailure('rejected','VALIDATION_ERROR','准备编号无效，请返回原住宿。');return;}
 const sequence=++refreshSequence;const data=await main.load('/api/device-move-preparations/'+id);if(!data||sequence!==refreshSequence)return;
 await Promise.all([source.load('/api/rooms/'+data.preparation.sourceRoomId),target.load('/api/rooms/'+data.preparation.targetRoomId),loadCommand(),loadRead()]);
}
function validation(error:unknown){problem.value=new RequestFailure('rejected','VALIDATION_ERROR',error instanceof Error&&!('issues'in error)?error.message:'请明确核对数量、实体卡与处理原因，尚未提交。');}
async function reissue(){if(blocked.value||!preparation.value)return;problem.value=null;try{await changes.write({kind:'REISSUE',id},prepareMoveReissue(preparation.value,amount.value,reissueConfirmed.value));}catch(error:unknown){validation(error);}}
async function commit(){if(blocked.value||!preparation.value)return;problem.value=null;try{await risk.run('MOVE','/api/reservations/'+preparation.value.reservationId+'/stays/'+preparation.value.sourceStayId+'/move',preparedMoveCommit(preparation.value,finalConfirmed.value,deviceCheckouts.value),StayOperationResponseSchema);}catch(error:unknown){validation(error);}}
async function startRead(){if(blocked.value||!canReview.value||readPending.value||!preparation.value||!selectedCommandId.value)return;clearConfirmations();await router.replace({path:route.path,query:{command:selectedCommandId.value}});await reading.write({kind:'READ',deskId:preparation.value.deskId});}
async function reconcile(){if(blocked.value||!preparation.value||!selectedCommandId.value||!readId.value||!validRead.value||((decision.value==='REGISTER_CARD'||preparation.value.consumedAt)&&!successfulRead.value))return;problem.value=null;try{const input={commandId:selectedCommandId.value,readCommandId:readId.value,reason:reason.value,confirmed:reviewConfirmed.value};if(preparation.value.consumedAt)await changes.write({kind:'RECOVER',id},prepareMoveRecovery(preparation.value,input));else await changes.write({kind:'RECONCILE',id},prepareMoveReconciliation(preparation.value,{...input,decision:decision.value,unverified:unverified.value}));}catch(error:unknown){validation(error);}}
async function chooseCommand(event:Event){clearConfirmations();read.invalidate();read.value.value=null;await router.replace({path:route.path,query:{command:(event.target as HTMLSelectElement).value}});}
watch(deviceCheckouts,()=>{finalConfirmed.value=false;risk.cancel();},{deep:true,flush:'sync'});
watch(()=>[amount.value,decision.value],()=>{reissueConfirmed.value=false;reviewConfirmed.value=false;unverified.value='';});
watch(()=>JSON.stringify([preparation.value?.canCommit,preparation.value?.canReissue,preparation.value?.readyCardCount,preparation.value?.unverifiedCardCount,preparation.value?.consumedAt,preparation.value?.currentTargetStayVersion,preparation.value?.targetError,preparation.value?.commands,readResult.value?.result]),clearConfirmations);
watch(selectedCommandId,()=>{clearConfirmations();void loadCommand();});watch(readId,()=>{clearConfirmations();void loadRead();});
let timer:number|undefined;
function visibility(){clearConfirmations();reading.clear();if(document.visibilityState==='hidden'){for(const reader of [main,source,target,command,read]){reader.invalidate();reader.value.value=null;}}else void refresh();}
onMounted(()=>{if(document.visibilityState!=='hidden')void refresh();timer=window.setInterval(()=>{if(document.visibilityState==='visible'&&!blocked.value&&!confirmedAction.value&&!risk.pending.value&&(!preparation.value?.consumedAt||readPending.value))void refresh();},2000);document.addEventListener('visibilitychange',visibility);});
onBeforeUnmount(()=>{window.clearInterval(timer);document.removeEventListener('visibilitychange',visibility);clearConfirmations();});
</script>
<template><section class="device-move-preparation"><PageHeader title="目标房卡与换房准备" description="制卡准备保留原住宿，确认换房前目标卡不绑定。" help="制卡准备保留原住宿。下方确认换房前，目标卡不会绑定到原住宿，也不会因为部分失败自动把原住客退房。"><template #actions><el-button :disabled="writeBlocked||loading" @click="refresh">刷新换房准备</el-button></template></PageHeader>

<ProtectedOperationNotice :operation="changes.operation"/><ProtectedOperationNotice :operation="reading.operation"/><ProtectedOperationNotice :operation="risk.noticeOperation"/>
<OutcomeNotice v-if="problem" :failure="problem"/><OutcomeNotice v-if="main.failure.value" :failure="main.failure.value"/><OutcomeNotice v-if="source.failure.value" :failure="source.failure.value"/><OutcomeNotice v-if="target.failure.value" :failure="target.failure.value"/>
<CardRiskConfirmationPanel v-if="risk.pending.value" :key="risk.pending.value.snapshot" :risk="risk.pending.value" v-model:confirmed="risk.confirmed.value" :stale="risk.stale.value" :disabled="final.blocked.value" :request-id="risk.requestId.value" @confirm="risk.confirm" @cancel="risk.cancel"/>
<template v-if="preparation"><section class="inventory-panel"><h2>原房 {{source.value.value?.room.number??'待读取'}} → 目标房 {{target.value.value?.room.number??'待读取'}}</h2><p>{{preparation.move.scope==='ROOM'?'按原在住范围整房换房':'仅移动原方案勾选的在住人员'}} · {{preparation.move.reason}}</p><RouterLink :to="'/reservations/'+preparation.reservationId">核对原订单与住宿</RouterLink>
<p data-testid="move-ready-counts">可用于本次换房的目标卡 {{preparation.readyCardCount}} 张 · 尚未核实 {{preparation.unverifiedCardCount}} 张</p>
<p v-if="preparation.targetError" class="verification-note" role="alert">原方案已不能继续。原住宿或目标房状态已变化，请回原住宿重新核对；已制出的目标卡和原命令仍须处理，不会转绑到新方案。</p>
<p v-if="preparation.consumedAt" class="success-notice" data-testid="device-move-completed">换房已完成于 {{displayInstant(preparation.consumedAt)}}。<RouterLink :to="'/reservations/'+preparation.reservationId+'#stay-'+preparation.targetStayId">查看目标住宿与房卡</RouterLink></p>
<article v-for="card in preparation.cards" :key="card.id" class="card-row"><p>目标卡芯片：{{card.chipSerial}} · 卡面号另行补填，不由芯片号推断。</p><p>有效期 {{displayInstant(card.validFrom)}} 至 {{displayInstant(card.validUntil)}}</p><p>{{card.keyCardId?'已关联目标住宿':'保留在这份准备中，尚未关联住宿'}}</p></article>
</section>
<section class="inventory-panel"><h2>逐次制卡实际结果</h2><label>查看制卡批次<select :value="selectedCommandId" aria-label="查看制卡批次" :disabled="writeBlocked" @change="chooseCommand"><option v-for="(item,index) in preparation.commands" :key="item.id" :value="item.id">第 {{index+1}} 批 · {{commandStateLabels[item.state]}} · 请求 {{item.amount}} 张</option></select></label><p v-if="selectedCommand">本批已确认 {{selectedCommand.confirmedCardCount}} 张 · 尚未核实 {{selectedCommand.unverifiedCardCount}} 张。</p><OutcomeNotice v-if="command.failure.value" :failure="command.failure.value"/><CommandResult v-if="command.value.value" :command="command.value.value.command" :preparation-batch="selectedCommand??undefined"/>
</section>
<section v-if="canReview" class="inventory-panel" data-testid="move-reconciliation"><h2>未知结果先读卡核对</h2><p>使用本准备的桌位逐张读取实体卡。补登记只引用读卡结果；允许另外发卡只解除下一次制卡门槛，不会自动制卡，也不会改变未知历史。</p><el-button :disabled="blocked||!!readPending" @click="startRead">读取待核对的目标卡</el-button><OutcomeNotice v-if="read.failure.value" :failure="read.failure.value"/><CommandResult v-if="readResult" :command="readResult"/>
<p v-if="preparation.consumedAt" class="verification-note">换房已经完成。找回的未知卡必须重新读取，再按当前目标住宿版本登记；此处不能再次发卡。<RouterLink :to="'/key-cards?stay='+preparation.targetStayId">登记后前往目标房卡逐张注销</RouterLink></p><p v-if="readResult&&!freshRead" class="verification-note">旧读卡发生在完成换房之前，不能用于此次恢复，请重新读卡。</p><fieldset v-if="validRead" :disabled="blocked"><legend>明确处理这条未知命令</legend><label v-if="!preparation.consumedAt"><input v-model="decision" type="radio" value="REGISTER_CARD" :disabled="!successfulRead"/>把读到的目标卡补入本准备</label><label v-if="!preparation.consumedAt"><input v-model="decision" type="radio" value="ALLOW_REISSUE"/>允许另行准备需要的目标卡</label><label v-if="!preparation.consumedAt&&decision==='ALLOW_REISSUE'">本批未核实张数再确认<input v-model="unverified" inputmode="numeric" maxlength="3"/></label><label>目标卡核对原因<textarea v-model="reason" maxlength="500" rows="3"/></label><label class="checkbox-label"><input v-model="reviewConfirmed" type="checkbox"/>已逐张核对本批目标卡和剩余风险，确认此次处理</label><el-button type="primary" :disabled="!reviewConfirmed||!reason.trim()" @click="reconcile">{{preparation.consumedAt?'确认登记到当前目标住宿':decision==='REGISTER_CARD'?'确认补登记目标卡':'确认允许另行准备卡'}}</el-button></fieldset></section>
<section v-if="!preparation.consumedAt&&!preparation.targetError" class="inventory-panel"><h2>按需另外准备目标卡</h2><p>部分成功保留已经确认的卡；如需增加，请明确填写本次新增数量，默认一张，不按原批次数量自动补满。</p><fieldset :disabled="blocked||!preparation.canReissue"><label>另行准备卡数<input v-model="amount" inputmode="numeric" maxlength="3"/></label><label class="checkbox-label"><input v-model="reissueConfirmed" type="checkbox"/>已核对已制卡与实物需要，确认只追加上述数量</label><el-button :disabled="!reissueConfirmed" @click="reissue">提交额外目标卡准备</el-button></fieldset><p v-if="!preparation.canReissue" class="verification-note">当前不能再次制卡，请先等待或核对已有命令。</p></section>
<section v-if="!preparation.consumedAt" class="inventory-panel" data-testid="device-move-final"><h2>第二步：确认完成换房</h2><p>按后台保存的原方案提交。部分失败已有可用目标卡时可继续；仍有未知风险时还会要求单独确认。原方案失效后需重新核对。</p><DepartureDevicePanel v-model="deviceCheckouts" :reservation-id="preparation.reservationId" :input="departureInput" :write-failure="final.failure.value" :disabled="blocked||!preparation.canCommit"/><fieldset :disabled="blocked||!preparation.canCommit"><label class="checkbox-label"><input v-model="finalConfirmed" type="checkbox"/>已确认目标卡备好、办理范围和目标房无误，现在完成本次换房</label><el-button type="primary" :disabled="!finalConfirmed" @click="commit">确认目标卡并完成换房</el-button></fieldset><p v-if="!preparation.canCommit" class="verification-note">后台尚未允许完成换房，请核对目标卡、当前住宿与设备执行结果。</p></section>
</template></section></template>
<style scoped>.device-move-preparation,.inventory-panel{min-width:0}p,h2,label{overflow-wrap:anywhere}label{display:flex;gap:.5rem;align-items:flex-start;margin:1rem 0}label:has(textarea),label:has(select),label:has(input[inputmode]){flex-direction:column}input,select,textarea{max-width:100%;box-sizing:border-box}.card-row{border-top:1px solid var(--border,#ddd);padding:.75rem 0}</style>
