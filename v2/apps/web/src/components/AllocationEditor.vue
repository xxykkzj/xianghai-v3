<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { AllocationPlanSchema, AllocationPreviewResponseSchema, BuildingsResponseSchema, FloorRoomsResponseSchema, FloorsResponseSchema, RoomTypesResponseSchema, type AllocationPlacement, type AllocationPreviewResponse, type AllocationRecommendation, type Reservation, type RoomSummarySchema } from '@hms/contracts';
import { request, toFailure, RequestFailure } from '../api';
import { useSession } from '../stores/session';
import OutcomeNotice from './OutcomeNotice.vue';
import AllocationIssues from './AllocationIssues.vue';
const props = defineProps<{
  reservation?: Reservation;
  members: readonly { id: string; name: string; gender: 'MALE' | 'FEMALE' | null }[];
  during: { from: string; to: string };
  disabled?: boolean;
}>();
const emit = defineEmits<{ change: [placements: AllocationPlacement[]]; confirm: [plan: ReturnType<typeof AllocationPlanSchema.parse>] }>();
type Room = ReturnType<typeof RoomSummarySchema.parse> & { buildingName: string; floorName: string };
type Row = Extract<AllocationPlacement, { mode: 'PERSON' }>;
const session = useSession(); const rooms = ref<Room[]>([]); const roomTypes = ref<ReturnType<typeof RoomTypesResponseSchema.parse>['roomTypes']>([]);
const rows = ref<Row[]>([]); const chosen = ref<string[]>([]); const rosterPage = ref(1); const groupSize = ref(2); const preferredType = ref(''); const preferredTags = ref('');
const busy = ref(false); const loading = ref(false); const failure = shallowRef<RequestFailure | null>(null);
const preview = shallowRef<AllocationPreviewResponse | null>(null); const suggestion = shallowRef<AllocationPreviewResponse | null>(null);
let epoch = 0; let catalogEpoch = 0; let controller: AbortController | null = null;
const lockedMemberIds = computed(() => new Set(props.reservation?.stays.filter((stay) => stay.status === 'IN_HOUSE').flatMap((stay) => stay.memberIds) ?? []));
const movableMembers = computed(() => props.members.filter((member) => !lockedMemberIds.value.has(member.id)));
const visibleMembers = computed(() => movableMembers.value.slice((rosterPage.value - 1) * 25, rosterPage.value * 25));
const rosterPages = computed(() => Math.max(1, Math.ceil(movableMembers.value.length / 25)));
const assigned = computed(() => new Set(rows.value.flatMap((row) => row.memberIds)));
const unassignedCount = computed(() => movableMembers.value.filter((member) => !assigned.value.has(member.id)).length);
function roomLabel(room: Room) { return `${room.buildingName} · ${room.floorName} · ${room.number}（${room.bedCount} 床）`; }
function rowLabel(row: Row, index: number) { const room = rooms.value.find((item) => item.id === row.roomId); return `第 ${index + 1} 间 · ${room ? roomLabel(room) : '待选房间'}`; }
function exportRows(): Row[] { return rows.value.filter((row) => row.memberIds.length > 0).map((row) => ({ ...row, during: { ...row.during }, memberIds: [...row.memberIds] })); }
function addRow() { rows.value.push({ clientId: crypto.randomUUID(), mode: 'PERSON', roomId: '', roomVersion: 1, during: { ...props.during }, allocationMode: 'EXCLUSIVE', memberIds: [] }); }
function changeRoom(row: Row) { const room = rooms.value.find((item) => item.id === row.roomId); if (room) row.roomVersion = room.version; }
function place(memberId: string, rowId: string) {
  for (const row of rows.value) row.memberIds = row.memberIds.filter((id) => id !== memberId);
  const target = rows.value.find((row) => row.clientId === rowId); if (target) target.memberIds.push(memberId);
}
function drag(event: DragEvent, id: string) { if (!props.disabled) event.dataTransfer?.setData('text/plain', id); }
function drop(event: DragEvent, rowId: string) { const id = event.dataTransfer?.getData('text/plain'); if (!props.disabled && id && movableMembers.value.some((member) => member.id === id)) place(id, rowId); }
async function loadRooms() {
  const current = ++catalogEpoch; controller?.abort(); controller = new AbortController(); const signal = controller.signal;
  loading.value = true; failure.value = null;
  try {
    const [buildingData, typeData] = await Promise.all([request('/api/buildings', BuildingsResponseSchema, { signal }), request('/api/room-types', RoomTypesResponseSchema, { signal })]);
    const all = await Promise.all(buildingData.buildings.filter((building) => !building.archived).map(async (building) => {
      const floors = (await request(`/api/buildings/${building.id}/floors`, FloorsResponseSchema, { signal })).floors;
      return (await Promise.all(floors.filter((floor) => !floor.archived).map(async (floor) => {
        const data = await request(`/api/floors/${floor.id}/rooms?date=${encodeURIComponent(props.during.from)}`, FloorRoomsResponseSchema, { signal });
        return data.rooms.filter((room) => room.kind === 'GUEST' && !room.archived).map((room) => ({ ...room, buildingName: building.name, floorName: floor.name }));
      }))).flat();
    }));
    if (current !== catalogEpoch) return;
    rooms.value = all.flat(); roomTypes.value = typeData.roomTypes;
    for (const row of rows.value) changeRoom(row);
  } catch (error: unknown) { if (current === catalogEpoch) failure.value = toFailure(error); }
  finally { if (current === catalogEpoch) loading.value = false; }
}
async function recommend(strategy: AllocationRecommendation['strategy']) {
  if (!props.reservation || busy.value || props.disabled || !chosen.value.length) return;
  const csrfToken = session.session?.csrfToken; if (!csrfToken) return;
  const current = ++epoch; busy.value = true; failure.value = null; preview.value = null; suggestion.value = null;
  const body: AllocationRecommendation = { expectedVersion: props.reservation.version, strategy, memberIds: [...chosen.value], during: { ...props.during }, preferredRoomTypeId: preferredType.value || null, preferredTags: preferredTags.value.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean), ...(strategy === 'GROUP_SIZE' ? { groupSize: groupSize.value } : {}) };
  try {
    const response = await request(`/api/reservations/${props.reservation.id}/${props.reservation.source === 'TEAM' ? 'team-allocation' : 'allocation'}/recommend`, AllocationPreviewResponseSchema, { method: 'POST', body: props.reservation.source === 'TEAM' ? {...body,splitByGender:true} : body, csrfToken, idempotencyKey: crypto.randomUUID() });
    if (current !== epoch) return;
    const selected = new Set(chosen.value);
    const retained = rows.value.map((row) => ({ ...row, memberIds: row.memberIds.filter((id) => !selected.has(id)) })).filter((row) => row.memberIds.length > 0);
    const proposed = response.placements.filter((row) => row.mode === 'PERSON').map((row): Row => ({ clientId: row.clientId, ...(row.stayId ? { stayId: row.stayId } : {}), mode: 'PERSON', roomId: row.roomId, roomVersion: row.roomVersion, during: { ...row.during }, allocationMode: row.allocationMode, memberIds: [...row.memberIds] }));
    rows.value = [...retained, ...proposed]; suggestion.value = response;
  } catch (error: unknown) { if (current === epoch) failure.value = toFailure(error); }
  finally { busy.value = false; }
}
async function check() {
  if (!props.reservation || busy.value || props.disabled) return;
  const current = ++epoch; const csrfToken = session.session?.csrfToken; if (!csrfToken) return;
  const parsed = AllocationPlanSchema.safeParse({ expectedVersion: props.reservation.version, placements: exportRows() });
  if (!parsed.success) { failure.value = new RequestFailure('rejected', 'VALIDATION_ERROR', '请完整填写各分房行的房间和日期。'); return; }
  busy.value = true; failure.value = null; preview.value = null;
  try { const result = await request(`/api/reservations/${props.reservation.id}/allocation/preview`, AllocationPreviewResponseSchema, { method: 'POST', body: parsed.data, csrfToken, idempotencyKey: crypto.randomUUID() }); if (current === epoch) preview.value = result; }
  catch (error: unknown) { if (current === epoch) failure.value = toFailure(error); }
  finally { busy.value = false; }
}
function confirm() { if (props.reservation && preview.value?.allowed && !props.disabled && !busy.value) emit('confirm', AllocationPlanSchema.parse({ expectedVersion: props.reservation.version, placements: exportRows() })); }
watch(rows, () => { ++epoch; preview.value = null; emit('change', exportRows()); }, { deep: true, flush: 'sync' });
watch([chosen, preferredType, preferredTags, groupSize], () => { ++epoch; }, { deep: true });
onMounted(async () => {
  rows.value = props.reservation?.stays.filter((stay) => stay.status === 'RESERVED').map((stay) => ({ clientId: crypto.randomUUID(), stayId: stay.id, mode: 'PERSON', allocationMode: stay.allocationMode, roomId: stay.roomId, roomVersion: 1, during: { ...stay.during }, memberIds: [...stay.memberIds] })) ?? [];
  chosen.value = [...(props.reservation?.unassignedMemberIds.length ? props.reservation.unassignedMemberIds : movableMembers.value.map((member) => member.id))];
  await loadRooms();
});
onBeforeUnmount(() => { ++epoch; ++catalogEpoch; controller?.abort(); });
</script>
<template>
  <section class="allocation-editor" aria-label="分房工作区">
    <div class="roster-heading"><h2>安排房间</h2><el-button :loading="loading" :disabled="disabled || busy" @click="loadRooms">刷新可选房间</el-button></div>
    <p class="muted">名单 {{ members.length }} 人 · 此方案待分房 {{ unassignedCount }} 人。房间列表用于选择，完整日期占用以核查结果为准。男女不能同住一间。</p>
    <OutcomeNotice v-if="failure" :failure="failure" />
    <fieldset :disabled="disabled || busy || loading" class="allocation-controls">
      <template v-if="reservation"><div class="reservation-fields"><label>优先房型<select aria-label="优先房型" v-model="preferredType"><option value="">不指定</option><option v-for="type in roomTypes" :key="type.id" :value="type.id">{{ type.name }}</option></select></label><label>偏好标签<input v-model="preferredTags" placeholder="用逗号分隔，例如大床、安静" /></label></div>
      <div class="form-actions shortcut-actions"><el-button @click="recommend('EACH_PERSON')">每人一间</el-button><el-button @click="recommend('ALL_TOGETHER')">全部住一间</el-button><label class="group-size">每间人数<input v-model.number="groupSize" type="number" min="1" max="100" /></label><el-button @click="recommend('GROUP_SIZE')">每 N 人一间</el-button><el-button @click="recommend('RECOMMENDED')">按偏好推荐</el-button></div><p class="muted">快捷方式只处理勾选访客并生成可调整的方案，点击确认前不会保存。团队勾选成员就是本批名单，建议按男众、女众分别选房。</p><p class="verification-note">确认将整体替换本订单所有待入住安排。已入住段保持原状；只在实际修改或移除已登记房卡的住宿段时，须先处理该段房卡；未改动的房间保持原身份与房卡。</p></template>
      <div class="allocation-layout">
        <section class="allocation-roster" @dragover.prevent @drop.prevent="drop($event, '')"><h3>访客名单 <small>可拖到分房行，也可使用下拉选择</small></h3>
          <div v-if="reservation" class="form-actions"><el-button @click="chosen = [...reservation.unassignedMemberIds]">选择全部待分房</el-button><el-button @click="chosen = []">清空选择</el-button><span>已勾选 {{ chosen.length }} 人</span></div>
          <div v-for="member in visibleMembers" :key="member.id" class="allocation-member" draggable="true" @dragstart="drag($event, member.id)">
            <label v-if="reservation" class="checkbox-label"><input v-model="chosen" type="checkbox" :value="member.id" />{{ member.name }} · {{ member.gender === 'MALE' ? '男众' : member.gender === 'FEMALE' ? '女众' : '性别待核对' }}</label><strong v-else>{{ member.name }}</strong>
            <label>安排到<select :aria-label="`${member.name}安排到`" :value="rows.find((row) => row.memberIds.includes(member.id))?.clientId ?? ''" @change="place(member.id, ($event.target as HTMLSelectElement).value)"><option value="">暂不分房</option><option v-for="(row, index) in rows" :key="row.clientId" :value="row.clientId">{{ rowLabel(row, index) }}</option></select></label>
          </div>
          <div v-if="rosterPages > 1" class="form-actions"><el-button :disabled="rosterPage === 1" @click="rosterPage--">上一页访客</el-button><span>{{ rosterPage }} / {{ rosterPages }}</span><el-button :disabled="rosterPage === rosterPages" @click="rosterPage++">下一页访客</el-button></div>
          <p v-if="lockedMemberIds.size" class="verification-note">{{ lockedMemberIds.size }} 位已入住访客及其住宿段保持原状，继续占用房间。</p>
        </section>
        <section class="allocation-rows"><el-button @click="addRow">添加分房行</el-button>
          <article v-for="(row, index) in rows" :key="row.clientId" class="allocation-row" data-testid="allocation-row" @dragover.prevent @drop.prevent="drop($event, row.clientId)">
            <div class="roster-heading"><h3>第 {{ index + 1 }} 间 · {{ row.memberIds.length }} 人</h3><el-button @click="rows.splice(index, 1)">移除此行</el-button></div>
            <label>房间<select v-model="row.roomId" :aria-label="`第 ${index + 1} 间房间`" @change="changeRoom(row)"><option value="">请选择房间</option><option v-for="room in rooms" :key="room.id" :value="room.id">{{ roomLabel(room) }}</option></select></label>
            <div class="reservation-fields"><label>到达<input v-model="row.during.from" :aria-label="`第 ${index + 1} 间到达`" type="date" /></label><label>离开<input v-model="row.during.to" :aria-label="`第 ${index + 1} 间离开`" type="date" /></label><label>用房方式<select v-model="row.allocationMode" :aria-label="`第 ${index + 1} 间用房方式`"><option value="EXCLUSIVE">包房 · 空床保留</option><option value="SHARED">拼房 · 允许同性别合住</option></select></label></div>
            <p class="muted">{{ row.memberIds.map((id) => members.find((member) => member.id === id)?.name).join('、') || '将访客拖入，或在名单中选择此行。' }}</p>
          </article>
        </section>
      </div>
      <AllocationIssues v-if="suggestion" :issues="suggestion.issues" />
      <p v-if="suggestion && suggestion.unassignedMemberIds.length" class="verification-note">建议未安排 {{ suggestion.unassignedMemberIds.length }} 人。名单完整保留，可手动选房或稍后办理。</p>
      <el-button v-if="reservation" type="primary" @click="check">核查分房方案</el-button>
    </fieldset>
    <section v-if="preview" class="confirm-panel" data-testid="allocation-preview"><h3>{{ preview.allowed ? '方案已核查，可以确认' : '方案暂不能确认' }}</h3><p>本次安排 {{ preview.placements.length }} 间 · 待分房 {{ preview.unassignedMemberIds.length }} 人。提交时仍会核查最新库存。</p><AllocationIssues :issues="preview.issues" /><el-button v-if="preview.allowed" type="primary" :disabled="disabled || busy" @click="confirm">确认分房</el-button></section>
  </section>
</template>
