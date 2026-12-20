<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { KeyCardsResponseSchema, CheckInSchema, CheckOutSchema, type Reservation, type RoomStay, type KeyCard, type StayOperationResponse } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../../api';
import { stayLabels } from '../../reservations/presentation';
import { useSession } from '../../stores/session';
import { describeActualUse, displayInstant } from '../../stays/time';
import { roomCardsToClear } from '../../stays/room-card-clearance';
import { roomLabel } from '../../ledger/form';
import OutcomeNotice from '../OutcomeNotice.vue';
import StayActionForm from './StayActionForm.vue';
import CardIdentity from './CardIdentity.vue';
import TeamRoomRemoveForm from '../teams/TeamRoomRemoveForm.vue';
import DepartureDevicePanel from './DepartureDevicePanel.vue';
import type {DepartureDeskSelection} from '../../stays/departure-device';
const session=useSession();
const props = defineProps<{ reservation: Reservation; disabled: boolean; result: StayOperationResponse | null; writeFailure?:RequestFailure|null }>();
const emit = defineEmits<{ submit: [command:{url:string;body:unknown}] }>();
type Action = 'CHECK_IN'|'CHECK_OUT'|'EXTEND'|'MOVE'|'UNUSED'|'CARDS';
const teamRooms=computed(()=>props.reservation.source==='TEAM'&&props.reservation.mode==='ROOM_BLOCK');
const teamRemoval=shallowRef<{stay:RoomStay;kind:'UNUSED'|'CHECKOUT'}|null>(null);
const selected = shallowRef<{stay:RoomStay;action:Action} | null>(null); const form = ref<HTMLElement | null>(null);
const batchAction=ref<'CHECK_IN'|'CHECK_OUT'>('CHECK_IN'); const batchIds=ref<string[]>([]);
const batchDeviceCheckouts=ref<DepartureDeskSelection[]>([]);
const batchAttempted = ref(false);
const batchClearance = shallowRef<ReturnType<typeof roomCardsToClear>>([]);
const batchConfirmed = ref<string[]>([]);
const batchDepartureInput=computed(()=>batchAction.value==='CHECK_OUT'&&batchIds.value.length?{operation:'CHECK_OUT',expectedVersion:props.reservation.version,selections:props.reservation.stays.filter(stay=>batchIds.value.includes(stay.id)).map(stay=>({scope:'ROOM',stayId:stay.id,expectedStayVersion:stay.version})),occurrence:{kind:'NOW'}}:null);
const batchCandidates=computed(()=>props.reservation.stays.filter(stay=>batchAction.value==='CHECK_IN'?hasArrivals(stay):(hasGuests(stay)||stay.capacityRetained)));
const cards = shallowRef<KeyCard[]>([]); const failure = shallowRef<RequestFailure | null>(null);
let sequence = 0; let controller: AbortController | null = null;
async function loadCards() {
  const current = ++sequence; controller?.abort(); controller = new AbortController(); failure.value = null;
  try { const response = await request(`/api/key-cards?reservationId=${encodeURIComponent(props.reservation.id)}`, KeyCardsResponseSchema, { signal:controller.signal }); if (current === sequence) cards.value = response.cards.filter((card) => card.reservationId === props.reservation.id); }
  catch (error:unknown) { if (current === sequence) failure.value = toFailure(error); }
}
function name(memberId:string) { return props.reservation.members.find((member) => member.id === memberId)?.name ?? '名单成员'; }
function inHouse(stay:RoomStay) { return stay.occupants?.filter((person) => person.active && person.actualCheckInAt && !person.actualCheckOutAt).length ?? null; }
function waiting(stay:RoomStay) { return stay.occupants?.filter((person) => person.active && person.status === 'RESERVED').length ?? null; }
function ready(stay:RoomStay) { return stay.cardSafety !== undefined && (props.reservation.mode === 'ROOM_BLOCK' || stay.occupants !== undefined); }
function hasArrivals(stay:RoomStay) { return props.reservation.mode === 'ROOM_BLOCK' ? stay.status === 'RESERVED' : (waiting(stay) ?? 0) > 0; }
function hasGuests(stay:RoomStay) { return props.reservation.mode === 'ROOM_BLOCK' ? stay.status === 'IN_HOUSE' : (inHouse(stay) ?? 0) > 0; }
function isMovedSource(stay:RoomStay) { return stay.status === 'MOVED' || (stay.nextStayIds?.length ?? 0) > 0; }
function cardsFor(stay:RoomStay) { return cards.value.filter((card) => card.stayId === stay.id); }
const cardLabels = { ISSUED:'已发', RETURNED:'已收回', REVOKED:'已注销', LOST:'遗失' };
const taskLabels = { PENDING:'待清扫', IN_PROGRESS:'处理中', DONE:'已完成', CANCELLED:'已撤销' };
const renewedCardStays=computed(()=>props.result?.operation.type==='STAY_EXTENDED'?props.reservation.stays.filter(stay=>props.result!.operation.affectedStayIds.includes(stay.id)&&stay.cardSafety&&stay.cardSafety.keyMode!=='NONE'&&['RESERVED','IN_HOUSE'].includes(stay.status)):[]);
const ordered = computed(() => [...props.reservation.stays].sort((a,b) => {
  const active = (stay:RoomStay) => ['RESERVED','IN_HOUSE'].includes(stay.status) ? 0 : 1;
  return active(a)-active(b) || (a.actualCheckInAt ?? '').localeCompare(b.actualCheckInAt ?? '') || a.id.localeCompare(b.id);
}));
function batch() {
  if (props.disabled || !batchIds.value.length || batchClearance.value.some(room => !batchConfirmed.value.includes(room.stayId))) return;
  const rows = props.reservation.stays.filter(stay => batchIds.value.includes(stay.id));
  if (rows.length !== batchIds.value.length || rows.some(stay => !ready(stay))) return;
  const base = { expectedVersion: props.reservation.version, occurrence: { kind: 'NOW' } };
  const selections = rows.map(stay => ({ scope: 'ROOM', stayId: stay.id, expectedStayVersion: stay.version }));
  const checkingIn = batchAction.value === 'CHECK_IN';
  const body = checkingIn ? CheckInSchema.parse({ ...base, selections }) : CheckOutSchema.parse({
    ...base, selections: selections.map(row => ({
      ...row, returnCardIds: [], capacityDisposition: 'RELEASE',
      ...(batchConfirmed.value.includes(row.stayId) ? { confirmRoomCardsCleared: true } : {}),
    })),
    ...(batchDeviceCheckouts.value.length ? { deviceCheckouts: batchDeviceCheckouts.value } : {}),
  });
  selected.value = null;
  teamRemoval.value = null;
  batchAttempted.value = !checkingIn;
  emit('submit', { url: `/api/reservations/${props.reservation.id}/stays/${checkingIn ? 'check-in' : 'check-out'}`, body });
}
function resetBatchClearance() {
  batchAttempted.value = false;
  batchClearance.value = [];
  batchConfirmed.value = [];
}
watch([batchIds, batchDeviceCheckouts], resetBatchClearance, { deep: true });
watch(() => props.writeFailure, error => {
  if (!batchAttempted.value) return;
  const rooms = roomCardsToClear(error).filter(room => batchIds.value.includes(room.stayId));
  if (!rooms.length) return;
  batchClearance.value = rooms;
  batchConfirmed.value = batchConfirmed.value.filter(id => !rooms.some(room => room.stayId === id));
});
watch(batchAction,()=>{batchIds.value=[];});
async function removeTeam(stay:RoomStay,kind:'UNUSED'|'CHECKOUT') { resetBatchClearance();selected.value=null;teamRemoval.value={stay,kind};await nextTick();form.value?.scrollIntoView({behavior:'smooth',block:'start'}); }
async function open(stay:RoomStay, action:Action) { resetBatchClearance();teamRemoval.value=null; selected.value = {stay,action}; await nextTick(); form.value?.scrollIntoView({behavior:'smooth',block:'start'}); }
watch(() => props.reservation.version, () => { selected.value = null; teamRemoval.value=null; batchIds.value=[]; void loadCards(); }, { immediate:true });
onBeforeUnmount(() => { ++sequence; controller?.abort(); });
</script>
<template>
  <section class="stay-workspace"><div class="roster-heading"><h2>住宿办理</h2><RouterLink to="/key-cards" class="text-link">房卡清单</RouterLink></div>
    <p class="muted">按实际到离逐房、逐人办理。名单成员和房间容量与实际在住人数分别记录。</p>
    <OutcomeNotice v-if="failure" :failure="failure" />
    <section v-if="result" data-testid="stay-operation-result" class="stay-operation-result" role="status"><h3>住宿操作已确认</h3><p>发生时间 {{ displayInstant(result.operation.occurredAt) }} · 登记时间 {{ displayInstant(result.operation.recordedAt) }}</p><p v-if="result.cleaningTasks.length">清扫：<span v-for="task in result.cleaningTasks" :key="task.id">{{ taskLabels[task.status] }}{{ task.actionable === false ? '（仍有人在住，暂不可执行）' : '' }} </span></p><p v-if="result.pendingReturnCards.length">仍有 {{ result.pendingReturnCards.length }} 张原卡待收回，请到房卡清单逐张核对。</p></section>
    <section v-if="renewedCardStays.length" class="verification-note" data-testid="renewed-card-reminder"><h3>续住后请重新制卡</h3><p>续住只延长住宿安排，不会自动延长实体卡有效期。请按新的计划离店日重新制卡，并继续收回或核对原卡；旧卡仍按原真实有效期生效。</p><article v-for="stay in renewedCardStays" :key="stay.id"><p>{{roomLabel(stay)}} · 新离店日 {{stay.during.to}}</p><RouterLink v-if="stay.cardSafety?.keyMode==='DEVICE'&&session.has('devices.commands')" :to="{path:'/device-commands/new',query:{kind:'ISSUE',reservationId:reservation.id,stayId:stay.id}}">按新离店日重新设备制卡</RouterLink><el-button v-else-if="stay.cardSafety?.keyMode==='MANUAL'" :disabled="disabled" @click="open(stay,'CARDS')">登记续住后已重新制的卡</el-button><RouterLink :to="'/key-cards?stay='+stay.id">核对续住前的原卡</RouterLink></article></section>
    <div v-if="teamRemoval" ref="form"><TeamRoomRemoveForm :key="`${teamRemoval.stay.id}:${teamRemoval.kind}`" :reservation="reservation" :stay="teamRemoval.stay" :kind="teamRemoval.kind" :disabled="disabled" :write-failure="writeFailure??null" @close="teamRemoval=null" @submit="emit('submit',$event)"/></div>
    <div v-if="selected" ref="form"><StayActionForm :key="`${selected.stay.id}:${selected.action}`" :reservation="reservation" :stay="selected.stay" :action="selected.action" :cards="cards" :disabled="disabled" :write-failure="writeFailure??null" @close="selected=null" @submit="emit('submit',$event)" /></div>
    <details v-if="ordered.length" class="bulk-entry stay-batch"><summary>按房间批量办理</summary><fieldset :disabled="disabled"><label>批量办理类型<select v-model="batchAction" aria-label="批量办理类型"><option value="CHECK_IN">办理入住</option><option v-if="!teamRooms" value="CHECK_OUT">办理退房</option></select></label><label v-for="stay in batchCandidates" :key="stay.id" class="checkbox-label"><input v-model="batchIds" type="checkbox" :value="stay.id" :disabled="!ready(stay)" :aria-label="`选择 ${roomLabel(stay)} 批量办理`"/>{{ roomLabel(stay) }} · {{ stay.during.from }} 至 {{ stay.during.to }}</label><p v-if="teamRooms">本次只办理所选房间入住。团队减房请逐房使用未用撤回或用过退房，并先处理原房卡。</p><p v-else>仅处理所选住宿段，其他房间保持不变。整房退房会结束所选段内尚未到访客的安排并释放本段容量，未处理原卡保留为待收回。如需保留待到安排，请到单房选择按人退房。</p><DepartureDevicePanel v-if="batchAction==='CHECK_OUT'" v-model="batchDeviceCheckouts" :reservation-id="reservation.id" :input="batchDepartureInput" :write-failure="writeFailure??null" :disabled="disabled"/>
      <fieldset v-for="room in batchClearance" :key="room.stayId" class="verification-note">
        <legend>{{ roomLabel(room) }} · 未收 {{ room.outstanding }} 张</legend>
        <label class="checkbox-label"><input v-model="batchConfirmed" type="checkbox" :value="room.stayId" />已收回该房卡或已在必达按房退房</label>
      </fieldset>
      <el-button type="primary" :disabled="!batchIds.length || batchClearance.some(room => !batchConfirmed.includes(room.stayId))" @click="batch">{{ batchAction==='CHECK_IN'?'确认所选房间入住':'确认所选房间退房' }}</el-button></fieldset></details>
    <p v-if="!ordered.length" class="muted">尚未分房，名单完整保留。</p>
    <div class="stay-list"><article v-for="stay in ordered" :id="`stay-${stay.id}`" :key="stay.id" :data-testid="`stay-${stay.id}`" class="stay-card">
      <div class="roster-heading"><h3>{{ roomLabel(stay) }}</h3><span class="room-state">{{ stay.capacityRetained ? '实际使用后保留包房' : stayLabels[stay.status] }}</span></div>
      <p>{{ stay.during.from }} 至 {{ stay.during.to }}<span v-if="stay.emptyOn"> · 零晚历史 {{ stay.emptyOn }}</span></p>
      <p v-if="stay.originalDuring && (stay.originalDuring.from !== stay.during.from || stay.originalDuring.to !== stay.during.to)" class="muted">原计划 {{ stay.originalDuring.from }} 至 {{ stay.originalDuring.to }}</p>
      <p>{{ stay.gender === 'MALE' ? '男众' : '女众' }} · {{ stay.allocationMode === 'EXCLUSIVE' ? '包房' : '拼房' }} · {{ ['RESERVED','IN_HOUSE'].includes(stay.status) ? '保留' : '原安排' }} {{ stay.heldBedIds.length }} 张床</p>
      <p v-if="reservation.mode === 'ROOM_BLOCK'">{{reservation.source === 'TEAM' ? '团队按房' : '按房预约'}} · 在住人数未登记</p><p v-else-if="stay.occupants">在住 {{ inHouse(stay) }} 人 · 待入住 {{ waiting(stay) }} 人</p><p v-else class="verification-note">实际到离资料待核对，请刷新后办理。</p>
      <p v-if="stay.actualCheckInAt">{{ describeActualUse(stay.actualCheckInAt,stay.actualCheckOutAt) }}</p>
      <ul v-if="stay.occupants" class="stay-occupants"><li v-for="person in stay.occupants" :key="person.id">{{ name(person.memberId) }} · {{ stayLabels[person.status] }}<small v-if="person.actualCheckInAt">入住 {{ displayInstant(person.actualCheckInAt) }}</small><small v-if="person.actualCheckOutAt">离开 {{ displayInstant(person.actualCheckOutAt) }} · {{ describeActualUse(person.actualCheckInAt,person.actualCheckOutAt) }}</small><small v-if="person.releaseReason">原因：{{ person.releaseReason }}</small></li></ul>
      <p v-else>{{ stay.memberIds.map(name).join('、') }}</p>
      <a v-if="stay.previousStayId" class="stay-history-link" :href="`#stay-${stay.previousStayId}`">查看来源住宿段</a><a v-for="next in stay.nextStayIds" :key="next" class="stay-history-link" :href="`#stay-${next}`">查看换房后续</a>
      <section v-if="stay.cardSafety" class="card-facts"><h4>{{ stay.cardSafety.keyMode === 'NONE' ? '无门锁楼栋' : stay.cardSafety.keyMode === 'MANUAL' ? '人工房卡登记' : '设备房卡' }}</h4><p v-if="stay.cardSafety.keyMode !== 'NONE'">{{ stay.cardSafety.ready ? '当前登记的房卡满足入住条件' : '请核对房卡，尚未满足入住条件' }}</p><div v-for="card in cardsFor(stay)" :key="card.id"><CardIdentity :card="card" /><p>{{ cardLabels[card.state] }}{{ card.returnRequiredAt && ['ISSUED','LOST'].includes(card.state) ? ' · 待收回' : '' }} · 有效至 {{ displayInstant(card.validUntil) }}</p></div><RouterLink v-if="cardsFor(stay).length" :to="`/key-cards?stay=${stay.id}`" class="text-link">处理本段房卡</RouterLink></section>
      <RouterLink v-if="session.has('devices.commands') && stay.cardSafety?.keyMode === 'DEVICE' && ['RESERVED','IN_HOUSE'].includes(stay.status) && !disabled" :to="{ path:'/device-commands/new',query:{kind:'ISSUE',reservationId:reservation.id,stayId:stay.id} }" class="text-link">设备制卡与补发</RouterLink>
      <div class="stay-actions"><template v-if="teamRooms"><el-button v-if="stay.status==='RESERVED' && !stay.actualCheckInAt && !stay.capacityRetained" :disabled="disabled || !ready(stay)" @click="removeTeam(stay,'UNUSED')">未用撤回</el-button><el-button v-if="hasGuests(stay)||stay.capacityRetained" :disabled="disabled || !ready(stay)" @click="removeTeam(stay,'CHECKOUT')">用过退房</el-button></template><el-button v-if="hasArrivals(stay)" :disabled="disabled || !ready(stay)" @click="open(stay,'CHECK_IN')">办理入住</el-button><el-button v-if="!teamRooms && (hasGuests(stay) || stay.capacityRetained)" :disabled="disabled || !ready(stay)" @click="open(stay,'CHECK_OUT')">{{ stay.capacityRetained ? '结束本房并释放容量' : '办理退房' }}</el-button><el-button v-if="['RESERVED','IN_HOUSE'].includes(stay.status)" :disabled="disabled || !ready(stay)" @click="open(stay,'EXTEND')">续住</el-button><el-button v-if="hasGuests(stay)" :disabled="disabled || !ready(stay)" @click="open(stay,'MOVE')">换房</el-button><el-button v-if="!teamRooms && ['RESERVED','IN_HOUSE','CHECKED_OUT','MOVED'].includes(stay.status)" :disabled="disabled || !ready(stay) || isMovedSource(stay)" @click="open(stay,'UNUSED')">更正未使用</el-button><el-button v-if="['RESERVED','IN_HOUSE'].includes(stay.status) && stay.cardSafety?.keyMode === 'MANUAL'" :disabled="disabled || !!failure" @click="open(stay,'CARDS')">登记人工房卡</el-button></div>
      <p v-if="isMovedSource(stay)" class="muted">换房来源历史不可更正为未使用。</p>
    </article></div>
  </section>
</template>
