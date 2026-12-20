<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import {computed,onBeforeUnmount,onMounted,ref,watch} from 'vue';
import {useRoute,useRouter} from 'vue-router';
import {IdSchema,StaffDeviceCommandResponseSchema} from '@hms/contracts';
import {useLatestRead} from '../integrations/read';
import {useDeviceCommandOperation} from '../devices/command-operation';
import {prepareCommandReconciliation} from '../devices/command-form';
import {needsDeviceReconciliation,isConfirmedNoCard} from '../devices/command-presentation';
import {RequestFailure} from '../api';
import {displayInstant} from '../stays/time';
import CommandResult from '../components/devices/CommandResult.vue';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
import OutcomeNotice from '../components/OutcomeNotice.vue';
const route=useRoute(),router=useRouter(),id=IdSchema.safeParse(route.params['id']);
const main=useLatestRead(StaffDeviceCommandResponseSchema),read=useLatestRead(StaffDeviceCommandResponseSchema);
const command=computed(()=>main.value.value?.command??null),readCommand=computed(()=>read.value.value?.command??null);
const readId=computed(()=>IdSchema.safeParse(route.query['read']).success?String(route.query['read']):null);
const confirmed=ref(false),reason=ref(''),decision=ref<'REGISTER_CARD'|'ALLOW_REISSUE'>('REGISTER_CARD'),unverified=ref('');
const readOperation=useDeviceCommandOperation('read-for:'+String(route.params['id']),async next=>{await router.replace({path:route.path,query:{read:next.id}});await loadRead();});
const reconciliation=useDeviceCommandOperation('reconcile:'+String(route.params['id']),async next=>{main.value.value={command:next};confirmed.value=false;reason.value='';unverified.value='';if(next.allowedReissue)read.value.value=null;});
const blocked=computed(()=>readOperation.operation.blocked.value||reconciliation.operation.blocked.value||main.loading.value||read.loading.value);
const needsReview=computed(()=>command.value!==null&&needsDeviceReconciliation(command.value));
const successfulRead=computed(()=>readCommand.value?.payload.kind==='READ'&&readCommand.value.result?.kind==='READ'&&readCommand.value.result.outcome==='SUCCESS'&&readCommand.value.result.card!==null);
const noCardRead=computed(()=>isConfirmedNoCard(readCommand.value));
const sameDesk=computed(()=>command.value!==null&&readCommand.value?.deskId===command.value.deskId);
const readPending=computed(()=>readCommand.value!==null&&['PENDING','CLAIMED'].includes(readCommand.value.state));
const registeredRead=computed(()=>command.value?.reconciliations.some(row=>row.readCommandId===readId.value&&row.decision==='REGISTER_CARD')??false);
const canSubmit=computed(()=>!!command.value?.currentStayVersion&&sameDesk.value&&!!readId.value&&confirmed.value&&!!reason.value.trim()&&(decision.value==='REGISTER_CARD'?successfulRead.value&&!registeredRead.value:(successfulRead.value||noCardRead.value)&&/^\d{1,3}$/.test(unverified.value)&&Number(unverified.value)===command.value.unverifiedCardCount));
async function loadRead(){if(readId.value&&(!command.value||needsReview.value))await read.load('/api/device-commands/'+readId.value);else{read.invalidate();read.value.value=null;}}
async function refresh(){if(!id.success){main.failure.value=new RequestFailure('rejected','VALIDATION_ERROR','命令编号无效，请从设备操作结果链接重新进入。');return;}await Promise.all([main.load('/api/device-commands/'+id.data),loadRead()]);}
async function startRead(){if(!command.value||blocked.value||readPending.value)return;confirmed.value=false;reason.value='';unverified.value='';await readOperation.write({kind:'READ',deskId:command.value.deskId});}
async function submit(){if(!command.value||!id.success||blocked.value||!canSubmit.value||!readId.value||command.value.currentStayVersion===null)return;try{await reconciliation.write(prepareCommandReconciliation({decision:decision.value,readCommandId:readId.value,expectedStayVersion:command.value.currentStayVersion,reason:reason.value,confirmed:confirmed.value,acknowledgedUnverifiedCount:Number(unverified.value)}),id.data);}catch{reconciliation.failure.value=new RequestFailure('rejected','VALIDATION_ERROR','请逐项核对读卡事实、未核实张数、原因和确认。');}}
function clearDecision(){confirmed.value=false;reason.value='';unverified.value='';}
watch(()=>JSON.stringify([command.value?.state,command.value?.businessState,command.value?.currentStayVersion,command.value?.confirmedCardCount,command.value?.unverifiedCardCount,command.value?.allowedReissue,command.value?.reconciliations,readId.value,readCommand.value?.result]),clearDecision);
watch(decision,()=>{confirmed.value=false;unverified.value='';});
watch(readId,()=>{read.value.value=null;clearDecision();void loadRead();});
let timer:number|undefined;
function visible(){if(document.visibilityState==='visible')void refresh();else{main.invalidate();read.invalidate();main.value.value=null;read.value.value=null;readOperation.clear();reconciliation.clear();clearDecision();}}
onMounted(()=>{void refresh();timer=window.setInterval(()=>{if(document.visibilityState==='visible'&&!blocked.value&&(command.value===null||['PENDING','CLAIMED','UNKNOWN'].includes(command.value.state)||command.value.businessState==='PENDING'||readPending.value))void refresh();},2000);document.addEventListener('visibilitychange',visible);});
onBeforeUnmount(()=>{window.clearInterval(timer);document.removeEventListener('visibilitychange',visible);clearDecision();});
</script>
<template><section class="command-page"><PageHeader title="设备操作结果"><template #actions><div class="form-actions"><RouterLink to="/devices">设备与桌位</RouterLink><el-button :disabled="blocked" @click="refresh">刷新命令结果</el-button></div></template></PageHeader>
<p>此链接可用于重新核对您自己的命令。创建回执只确认请求已接收，卡片和住宿结果以下方实际回报为准。</p>
<ProtectedOperationNotice :operation="readOperation.operation"/><ProtectedOperationNotice :operation="reconciliation.operation"/>
<OutcomeNotice v-if="main.failure.value" :failure="main.failure.value"/><OutcomeNotice v-if="readOperation.failure.value" :failure="readOperation.failure.value"/><OutcomeNotice v-if="reconciliation.failure.value" :failure="reconciliation.failure.value"/>
<template v-if="command"><CommandResult :command="command"/>
<RouterLink v-if="command.reservationId" :to="'/reservations/'+command.reservationId">刷新原住宿段</RouterLink>
<section v-if="needsReview" class="inventory-panel reconcile-panel" data-testid="command-reconciliation"><h2>先读卡，再明确处理</h2><p>把要核对的实体卡放在原桌位发卡器上，读卡不会重发。逐张补登记只使用设备实际读取的芯片、门锁和有效期。</p>
<el-button :disabled="blocked||readPending" @click="startRead">发起核对读卡</el-button>
<OutcomeNotice v-if="read.failure.value" :failure="read.failure.value"/><CommandResult v-if="readCommand" :command="readCommand"/>
<p v-if="readCommand&&!sameDesk" class="verification-note">读卡与原操作桌位不一致，不能确认。</p>
<fieldset v-if="sameDesk&&(successfulRead||noCardRead)" :disabled="blocked"><legend>核对决定</legend>
<label><input v-model="decision" type="radio" value="REGISTER_CARD" :disabled="!successfulRead||registeredRead"/>把本次读到的卡补登记到原住宿</label>
<label><input v-model="decision" type="radio" value="ALLOW_REISSUE"/>确认核对范围，允许另外发卡</label>
<p v-if="registeredRead">此读卡已补登记；如仍需另发卡，须单独确认允许，不会自动执行。</p>
<p v-if="decision==='ALLOW_REISSUE'" class="verification-note">仍有 {{command.unverifiedCardCount}} 张未核实。允许另发不能证明这些卡不存在或失效；请先处理实物风险。新的发卡需要另行填写数量并提交。</p>
<label v-if="decision==='ALLOW_REISSUE'">再次输入未核实张数<input v-model="unverified" inputmode="numeric" maxlength="3"/></label>
<label>核对与处理原因<textarea v-model="reason" maxlength="500" rows="3"/></label>
<label class="checkbox-label"><input v-model="confirmed" type="checkbox"/>已逐张核对实体卡、读卡事实和剩余风险，明确确认以上决定</label>
<el-button type="primary" :disabled="!canSubmit" @click="submit">{{decision==='REGISTER_CARD'?'确认补登记此读卡':'确认允许另行发卡'}}</el-button></fieldset></section>
<section v-if="command.allowedReissue" class="verification-note" data-testid="command-reissue-allowed"><h2>已记录允许另行发卡</h2><p>仍有 {{command.unverifiedCardCount}} 张未核实。原命令历史保持原状；系统没有自动重发，请按实物需要另行选择数量。</p></section>
<RouterLink v-if="command.payload.kind==='ISSUE'&&command.reservationId&&command.roomStayId&&(command.allowedReissue||command.state==='SUCCEEDED'||(command.state==='FAILED'&&command.businessState!=='REQUIRES_RECONCILIATION'))" :to="{path:'/device-commands/new',query:{kind:'ISSUE',reservationId:command.reservationId,stayId:command.roomStayId,deskId:command.deskId}}">另行填写需要补发的数量</RouterLink>
<section v-if="command.reconciliations.length" class="inventory-panel"><h2>人工核对记录</h2><article v-for="item in command.reconciliations" :key="item.id"><p>{{item.decision==='REGISTER_CARD'?'已补登记读到的卡':'已记录允许另行发卡'}} · {{displayInstant(item.createdAt)}}</p><p>当时已确认 {{item.confirmedCount}} 张 · 未核实 {{item.unverifiedCount}} 张</p></article></section>
</template></section></template>
<style scoped>.command-page,.reconcile-panel{min-width:0}p,h1,h2,label{overflow-wrap:anywhere}label{display:flex;gap:.5rem;align-items:flex-start;margin:1rem 0}label:has(textarea),label:has(input[inputmode]){flex-direction:column}textarea,input{max-width:100%;box-sizing:border-box}.reconcile-panel{margin-top:1rem}fieldset{min-width:0}</style>
