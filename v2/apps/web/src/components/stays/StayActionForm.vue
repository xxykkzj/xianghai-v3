<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { CheckInSchema, CheckOutSchema, ExtendStaySchema, MoveStaySchema, MarkStayUnusedSchema, RecordManualCardsSchema, StayPreviewResponseSchema, roomCardClearanceIntent, type Reservation, type RoomStay, type KeyCard, type Occurrence, type BuildingSchema } from '@hms/contracts';
import { request, RequestFailure, toFailure } from '../../api';
import { useSession } from '../../stores/session';
import { shanghaiInputToInstant } from '../../stays/time';
import { emptyManualCard, manualCardPayload } from '../../stays/card-form';
import { cardIdentityLabel } from '../../stays/card-identity';
import { roomCardsToClear } from '../../stays/room-card-clearance';
import OutcomeNotice from '../OutcomeNotice.vue';
import OccurrenceFields from './OccurrenceFields.vue';
import ManualCardsEditor from './ManualCardsEditor.vue';
import StayRoomPicker from './StayRoomPicker.vue';
import StayIssues from './StayIssues.vue';
import DepartureDevicePanel from './DepartureDevicePanel.vue';
import type {DepartureDeskSelection} from '../../stays/departure-device';
const props = defineProps<{ reservation: Reservation; stay: RoomStay; action: 'CHECK_IN'|'CHECK_OUT'|'EXTEND'|'MOVE'|'UNUSED'|'CARDS'; cards: readonly KeyCard[]; disabled: boolean; devicePreparationMode?:boolean; deviceSubmissionReady?:boolean;writeFailure?:RequestFailure|null }>();
const emit = defineEmits<{ submit: [command: { url: string; body: unknown }]; close: []; prepareMove:[body:unknown]; targetChange:[roomId:string|null]; planChange:[] }>();
const session = useSession();
const scope = ref<'ROOM'|'PEOPLE'>('ROOM'); const occupantIds = ref<string[]>([]); const returnCardIds = ref<string[]>([]); const capacity = ref<''|'KEEP'|'RELEASE'>('');
const reason = ref(''); const newTo = ref(props.stay.during.to); const backfill = ref(false); const occurredAt = ref(''); const backfillReason = ref('');
const manualCards = ref(props.action === 'CARDS' ? [emptyManualCard()] : []);
const deviceCheckouts=ref<DepartureDeskSelection[]>([]);
const departureInput=computed(()=>!backfill.value&&!props.devicePreparationMode&&['CHECK_OUT','MOVE'].includes(props.action)&&!props.stay.capacityRetained&&!(props.action==='MOVE'&&target.value?.keyMode==='DEVICE')?{operation:props.action==='MOVE'?'MOVE':'CHECK_OUT',expectedVersion:props.reservation.version,selections:[{stayId:props.stay.id,expectedStayVersion:props.stay.version,scope:scope.value,...(scope.value==='PEOPLE'?{occupantIds:occupantIds.value}:{})}],occurrence:{kind:'NOW'}}:null);
const target = shallowRef<{ id: string; version: number; keyMode: ReturnType<typeof BuildingSchema.parse>['keyMode'] } | null>(null);
const allocationMode = ref(props.stay.allocationMode); const targetStayId = crypto.randomUUID();
const preview = shallowRef<ReturnType<typeof StayPreviewResponseSchema.parse> | null>(null); const previewBody = shallowRef<unknown>(null); const checking = ref(false); const failure = shallowRef<RequestFailure | null>(null);
let sequence = 0;
const titles = { CHECK_IN:'办理入住', CHECK_OUT:'办理退房', EXTEND:'续住', MOVE:'换房', UNUSED:'更正未使用', CARDS:'登记人工房卡' };
const releasingCapacity = computed(() => props.action === 'CHECK_OUT' && props.stay.capacityRetained);
const title = computed(() => releasingCapacity.value ? '结束本房并释放容量' : titles[props.action]);
const eligible = computed(() => (props.stay.occupants ?? []).filter((person) => props.action === 'CHECK_IN' ? person.active && person.status === 'RESERVED' : person.active && person.status === 'IN_HOUSE'));
const pendingPeople = computed(() => (props.stay.occupants ?? []).filter(person => person.active && person.status === 'RESERVED'));
const outstanding = computed(() => props.cards.filter((card) => card.stayId === props.stay.id && ['ISSUED','LOST'].includes(card.state)));
const missingOldCards = computed(() => props.action === 'MOVE' && (props.stay.cardSafety?.outstandingCardIds.length ?? outstanding.value.length) > 0);
const chooseCapacity = computed(() => props.action === 'CHECK_OUT' && scope.value === 'PEOPLE' && props.stay.allocationMode === 'EXCLUSIVE' && pendingPeople.value.length === 0 && occupantIds.value.length > 0 && eligible.value.every((person) => occupantIds.value.includes(person.id)));
const requiresReason = computed(() => ['EXTEND','MOVE','UNUSED'].includes(props.action));
const attemptedWrite = ref(false);
const clearance = shallowRef<ReturnType<typeof roomCardsToClear>[number]>();
const roomCardsCleared = ref(false);
const formBlocked = computed(() => props.disabled || checking.value || (requiresReason.value && !reason.value.trim()) || (scope.value === 'PEOPLE' && !occupantIds.value.length) || (chooseCapacity.value && !capacity.value) || (!!clearance.value && !roomCardsCleared.value));
function showClearance(error: RequestFailure | null | undefined) {
  const room = roomCardsToClear(error).find(item => item.stayId === props.stay.id);
  if (!room || props.devicePreparationMode || (props.action === 'CHECK_OUT' && scope.value !== 'ROOM')) return;
  clearance.value = room;
  roomCardsCleared.value = false;
}
watch(() => props.writeFailure, error => { if (attemptedWrite.value) showClearance(error); });
function personName(id: string) { return props.reservation.members.find((person) => person.id === id)?.name ?? '名单成员'; }
function occurrence(): Occurrence { return backfill.value ? { kind:'BACKFILL', occurredAt:shanghaiInputToInstant(occurredAt.value), reason:backfillReason.value } : { kind:'NOW' }; }
function body() {
  const base = { expectedVersion:props.reservation.version, occurrence:occurrence(),...(!backfill.value&&deviceCheckouts.value.length?{deviceCheckouts:deviceCheckouts.value.map(row=>({...row}))}:{}) };
  const selected = { stayId:props.stay.id, expectedStayVersion:props.stay.version, scope:scope.value, ...(scope.value === 'PEOPLE' ? { occupantIds:[...occupantIds.value] } : {}) };
  const proof = roomCardsCleared.value ? { confirmRoomCardsCleared: true } : {};
  if (props.action === 'CHECK_IN') return CheckInSchema.parse({ ...base, selections:[selected] });
  if (props.action === 'CHECK_OUT') return CheckOutSchema.parse({ ...base, selections:[{ ...selected, ...proof, returnCardIds:[...returnCardIds.value], ...(scope.value === 'ROOM' ? { capacityDisposition:'RELEASE' } : capacity.value ? { capacityDisposition:capacity.value } : {}) }] });
  const stayBase = { ...base, expectedStayVersion:props.stay.version };
  if (props.action === 'EXTEND') return ExtendStaySchema.parse({ ...stayBase, newTo:newTo.value, reason:reason.value });
  if (props.action === 'UNUSED') return MarkStayUnusedSchema.parse({ ...stayBase, ...proof, reason:reason.value });
  if (props.action === 'CARDS') return RecordManualCardsSchema.parse({ ...stayBase, cards:manualCards.value.map(manualCardPayload) });
  if (!target.value) throw new Error('请先选择目标房间。');
  return MoveStaySchema.parse({ ...stayBase, ...proof, scope:scope.value, ...(scope.value === 'PEOPLE' ? { occupantIds:[...occupantIds.value] } : {}), targetStayId, targetRoomId:target.value.id, targetRoomVersion:target.value.version, allocationMode:allocationMode.value, reason:reason.value, targetManualCards:target.value.keyMode === 'MANUAL' ? manualCards.value.map(manualCardPayload) : [] });
}
function path() { const base = `/api/reservations/${props.reservation.id}/stays`; return props.action === 'CHECK_IN' ? `${base}/check-in` : props.action === 'CHECK_OUT' ? `${base}/check-out` : `${base}/${props.stay.id}/${({ EXTEND:'extend', MOVE:'move', UNUSED:'unused', CARDS:'manual-cards' } as const)[props.action]}`; }
function validation(error: unknown) { return error instanceof RequestFailure ? error : new RequestFailure('rejected','VALIDATION_ERROR', error instanceof Error && !('issues' in error) ? error.message : '请核对本次选择、原因、日期和房卡登记是否填写完整。'); }
async function check() {
  if (formBlocked.value) return; failure.value = null; preview.value = null; previewBody.value = null;
  let data: unknown; try { data = body(); } catch (error: unknown) { failure.value = validation(error); return; }
  const csrfToken = session.session?.csrfToken; if (!csrfToken) return;
  const current = ++sequence; checking.value = true;
  try { const result = await request(`${path()}/preview`, StayPreviewResponseSchema, { method:'POST', body:data, csrfToken, idempotencyKey:crypto.randomUUID() }); if (current === sequence) { preview.value = result; previewBody.value = data; } }
  catch (error: unknown) { if (current === sequence) { failure.value = toFailure(error); showClearance(failure.value); } }
  finally { if (current === sequence) checking.value = false; }
}
function submit() {
  if (formBlocked.value) return; failure.value = null;
  if(props.action==='MOVE'&&target.value?.keyMode==='DEVICE'){
    if(!props.devicePreparationMode||!props.deviceSubmissionReady||backfill.value)return;
    try{emit('prepareMove',body());}catch(error:unknown){failure.value=validation(error);}return;
  }
  try {
    const data = body();
    if (['EXTEND','MOVE'].includes(props.action) && (!preview.value?.allowed
      || JSON.stringify(roomCardClearanceIntent(data).intent) !== JSON.stringify(roomCardClearanceIntent(previewBody.value).intent))) return;
    attemptedWrite.value = true;
    emit('submit', { url:path(), body:data });
  }
  catch (error: unknown) { failure.value = validation(error); }
}
function changeTarget(room: typeof target.value) { target.value = room; manualCards.value = room?.keyMode === 'MANUAL' ? [emptyManualCard()] : []; emit('targetChange',room?.id??null); }
function resetPlan() {
  ++sequence; checking.value = false; preview.value = null; previewBody.value = null;
  attemptedWrite.value = false; clearance.value = undefined; roomCardsCleared.value = false;
  emit('planChange');
}
watch([scope,occupantIds,returnCardIds,capacity,reason,newTo,backfill,occurredAt,backfillReason,manualCards,target,allocationMode], resetPlan, { deep:true });
watch(deviceCheckouts, resetPlan, { deep:true, flush:'sync' });
onBeforeUnmount(() => { ++sequence; });
</script>
<template>
  <section class="stay-action-panel" aria-label="住宿办理表单">
    <div class="roster-heading"><h2>{{ title }} · {{ stay.roomNumber }}</h2><el-button :disabled="disabled" @click="emit('close')">关闭办理</el-button></div>
    <p>{{ stay.during.from }} 至 {{ stay.during.to }} · {{ reservation.mode === 'ROOM_BLOCK' ? '团队按房，人数未登记' : '按人安排' }}</p>
    <OutcomeNotice v-if="failure" :failure="failure" />
    <fieldset v-if="clearance" :disabled="disabled || checking" class="verification-note">
      <legend>{{ stay.roomNumber }} · 未收 {{ clearance.outstanding }} 张</legend>
      <label class="checkbox-label"><input v-model="roomCardsCleared" type="checkbox" />已收回该房卡或已在必达按房退房</label>
    </fieldset>
    <p v-if="missingOldCards" class="verification-note">原住宿仍有未收回或遗失卡。换房不会使这些实体卡失效，原卡在真实有效期内仍可能开门，换房后须继续收回或核对处理。<RouterLink :to="`/key-cards?stay=${stay.id}`">前往原房卡清单</RouterLink></p>
    <p v-if="releasingCapacity" class="verification-note">仅释放实际使用后保留的包房容量，原实际退房时间和清扫历史保持不变。</p>
    <fieldset v-if="['CHECK_IN','CHECK_OUT','MOVE'].includes(action) && !releasingCapacity" :disabled="disabled || checking"><legend>本次办理范围</legend>
      <label class="checkbox-label"><input v-model="scope" type="radio" value="ROOM" />按整房办理</label><label v-if="reservation.mode === 'PERSON'" class="checkbox-label"><input v-model="scope" type="radio" value="PEOPLE" />按人选择</label>
      <template v-if="scope === 'PEOPLE'"><p class="muted">只勾选本次实际办理的人。未到、未选和已退访客的安排不会随之迁移。</p><label v-for="person in eligible" :key="person.id" class="checkbox-label"><input v-model="occupantIds" type="checkbox" :value="person.id" :aria-label="`办理 ${personName(person.memberId)}`" />{{ personName(person.memberId) }}</label></template>
      <p v-else>将办理本段{{ action === 'CHECK_IN' ? '尚未到达' : '实际在住' }}的全部对象；其他住宿段保持不变。</p>
    </fieldset>
    <p v-if="action === 'CHECK_OUT' && scope === 'ROOM' && pendingPeople.length" data-testid="whole-room-pending-warning" class="verification-note">整房退房后，{{ pendingPeople.length }} 位待到访客的安排也会结束并释放：{{ pendingPeople.map(person => personName(person.memberId)).join('、') }}。如需保留待到安排，请改选“按人选择”，只勾选实际离开的人。</p>
    <fieldset v-if="chooseCapacity" :disabled="disabled || checking"><legend>包房最后一人离开后的容量</legend><label class="checkbox-label"><input v-model="capacity" type="radio" value="KEEP" :disabled="reservation.status === 'PARTIALLY_CANCELLED'" />保留本房预留容量</label><label class="checkbox-label"><input v-model="capacity" type="radio" value="RELEASE" />结束本房并释放容量</label><p v-if="reservation.status === 'PARTIALLY_CANCELLED'" class="muted">部分取消的订单不能在最后一人离开后继续保留包房。</p></fieldset>
    <fieldset v-if="action === 'CHECK_OUT' && outstanding.length" :disabled="disabled || checking"><legend>退房后待收回的原卡</legend><p v-if="scope === 'ROOM' || occupantIds.length === eligible.length">整房或最后一人离开后，全部未处理原卡继续保留在待收回清单。</p><template v-else><p>卡没有个人归属记录，请明确选择本次要待收回的卡；不推断持卡人。</p><label v-for="card in outstanding" :key="card.id" class="checkbox-label"><input v-model="returnCardIds" type="checkbox" :value="card.id" />{{ cardIdentityLabel(card) }} · 原房间 {{ card.roomNumber }}</label></template></fieldset>
    <label v-if="action === 'EXTEND'">新的离开日期<input v-model="newTo" type="date" :disabled="disabled || checking" /></label>
    <div v-if="action === 'MOVE'"><StayRoomPicker :date="stay.during.from" :disabled="disabled || checking" @change="changeTarget" /><label>目标用房方式<select v-model="allocationMode" :disabled="disabled || checking"><option value="EXCLUSIVE">包房 · 空床保留</option><option value="SHARED" :disabled="reservation.mode === 'ROOM_BLOCK'">拼房 · 同性别合住</option></select></label><p v-if="target?.keyMode === 'MANUAL'" class="verification-note">目标房为人工模式：先完成真实线下制卡，再与换房一次提交。若换房拒绝或结果未知，原住宿不能视为已结束，已制实体卡须核对。</p><p v-if="target?.keyMode === 'DEVICE'" class="verification-note">设备换房先准备目标房卡，再明确确认换房；准备制卡不会结束原住宿。<RouterLink v-if="!devicePreparationMode" :to="{path:'/device-move-preparations/new',query:{reservationId:reservation.id,stayId:stay.id}}">进入设备换房准备</RouterLink></p><p v-if="devicePreparationMode && target && target.keyMode !== 'DEVICE'" class="verification-note">此入口仅用于设备目标房。人工或无门锁目标请返回原住宿办理。</p></div>
    <ManualCardsEditor v-if="action === 'CARDS' || (action === 'MOVE' && target?.keyMode === 'MANUAL')" v-model="manualCards" :disabled="disabled || checking" :replacement-options="action === 'CARDS' ? outstanding.map(card => ({ id:card.id,label:`${cardIdentityLabel(card)} · 原卡` })) : []" />
    <label v-if="requiresReason">办理原因<input v-model="reason" maxlength="500" autocomplete="off" :disabled="disabled || checking" /></label>
    <p v-if="action === 'UNUSED'" class="verification-note">{{ stay.status === 'CHECKED_OUT' ? '只更正此条历史与统计；原退房和清扫记录保留，不改变房间的新住客。' : '确认此段实际没有使用。将释放相应占用，不生成清扫；未处理房卡必须先处理。' }}</p>
    <OccurrenceFields v-model:backfill="backfill" v-model:occurred-at="occurredAt" v-model:reason="backfillReason" :disabled="disabled || checking" />
    <DepartureDevicePanel v-if="action==='CHECK_OUT'||(action==='MOVE'&&!devicePreparationMode)" v-model="deviceCheckouts" :reservation-id="reservation.id" :input="departureInput" :write-failure="writeFailure??null" :disabled="disabled||checking"/>
    <div v-if="action === 'EXTEND' || (action === 'MOVE' && !devicePreparationMode && target?.keyMode !== 'DEVICE')" class="form-actions"><el-button :disabled="formBlocked" :loading="checking" @click="check">{{ action === 'MOVE' ? '核查换房' : '核查续住' }}</el-button></div>
    <section v-if="preview" data-testid="stay-preview" class="confirm-panel"><h3>{{ preview.allowed ? '方案已核查，可以确认' : '当前方案不能确认' }}</h3><StayIssues :issues="preview.issues" /><p>提交仍会核查最新事实，不改变其他未选住宿段。</p></section>
    <slot v-if="devicePreparationMode" name="device-controls"/><p v-if="devicePreparationMode && backfill" class="verification-note">历史补记不能立即给当前门锁制卡。请返回原住宿核对历史记录。</p><div v-if="devicePreparationMode" class="form-actions"><el-button type="primary" :disabled="formBlocked || !deviceSubmissionReady || target?.keyMode !== 'DEVICE' || backfill" @click="submit">提交目标房制卡准备</el-button></div><div v-else class="form-actions"><el-button v-if="!['EXTEND','MOVE'].includes(action) || (preview?.allowed && target?.keyMode !== 'DEVICE')" type="primary" :disabled="formBlocked" @click="submit">{{ action === 'CHECK_IN' ? '确认办理入住' : action === 'CHECK_OUT' ? (releasingCapacity ? '确认释放保留容量' : '确认办理退房') : action === 'EXTEND' ? '确认续住' : action === 'MOVE' ? '确认换房' : action === 'UNUSED' ? '确认未使用' : '确认登记已制卡' }}</el-button></div>
  </section>
</template>
