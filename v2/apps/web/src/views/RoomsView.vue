<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import EmptyState from '../components/ui/EmptyState.vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { BuildingsResponseSchema, FloorsResponseSchema, FloorRoomsResponseSchema, RoomResponseSchema, type RoomSummarySchema } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../api';
import { useSession } from '../stores/session';
import { genderLabels, todayInShanghai } from '../inventory/presentation';
import OutcomeNotice from '../components/OutcomeNotice.vue';
import FloorPlan from '../components/FloorPlan.vue';
import RoomState from '../components/RoomState.vue';
import RoomClosures from '../components/RoomClosures.vue';
import StayHistorySearch from '../components/people/StayHistorySearch.vue';
import { canReadStayHistory } from '../history/query';

type Summary = ReturnType<typeof RoomSummarySchema.parse>;
const session = useSession();
const buildings = ref<ReturnType<typeof BuildingsResponseSchema.parse>['buildings']>([]);
const floors = ref<ReturnType<typeof FloorsResponseSchema.parse>['floors']>([]);
const buildingId = ref(''); const floorId = ref(''); const businessDate = ref(todayInShanghai());
const floorData = shallowRef<ReturnType<typeof FloorRoomsResponseSchema.parse> | null>(null);
const selected = shallowRef<Summary | null>(null);
const detail = shallowRef<ReturnType<typeof RoomResponseSchema.parse>['room'] | null>(null);
const problem = shallowRef<RequestFailure | null>(null); const detailProblem = shallowRef<RequestFailure | null>(null);
const drawer = ref<HTMLElement | null>(null);
const showingHistory = ref(false);
watch(() => selected.value?.id, () => { showingHistory.value = false; });
let previousFocus: HTMLElement | null = null;
const loading = ref(false); const detailLoading = ref(false);
let floorSequence = 0; let detailSequence = 0; let buildingSequence = 0;
let floorController: AbortController | null = null; let detailController: AbortController | null = null;
const currentRoom = computed(() => detail.value ?? selected.value);

async function loadBuildings() {
  try {
    buildings.value = (await request('/api/buildings', BuildingsResponseSchema)).buildings.filter((item) => !item.archived);
    buildingId.value = buildings.value[0]?.id ?? '';
  } catch (error: unknown) { problem.value = toFailure(error); }
}
async function loadFloors() {
  const sequence = ++buildingSequence;
  closeDetail(); floorId.value = ''; floors.value = []; floorData.value = null;
  ++floorSequence; floorController?.abort();
  if (!buildingId.value) return;
  problem.value = null;
  try {
    const response = await request(`/api/buildings/${buildingId.value}/floors`, FloorsResponseSchema);
    if (sequence !== buildingSequence) return;
    floors.value = response.floors.filter((item) => !item.archived);
    floorId.value = floors.value[0]?.id ?? '';
  } catch (error: unknown) { if (sequence === buildingSequence) problem.value = toFailure(error); }
}
async function loadFloor() {
  const id = floorId.value; const date = businessDate.value; const sequence = ++floorSequence;
  floorController?.abort(); floorController = new AbortController();
  floorData.value = null; closeDetail(); problem.value = null;
  if (!id || !date) { loading.value = false; return; }
  loading.value = true;
  try {
    const response = await request(`/api/floors/${id}/rooms?date=${encodeURIComponent(date)}`, FloorRoomsResponseSchema, { signal: floorController.signal });
    if (sequence !== floorSequence || id !== floorId.value || date !== businessDate.value) return;
    floorData.value = response;
  } catch (error: unknown) {
    if (sequence !== floorSequence) return;
    problem.value = toFailure(error);
    if (problem.value.httpStatus === 401 || problem.value.httpStatus === 403) await session.refresh();
  } finally { if (sequence === floorSequence) loading.value = false; }
}
async function openDetail(room: Summary) {
  const sequence = ++detailSequence;
  detailController?.abort(); detailController = new AbortController();
  if (!selected.value && document.activeElement instanceof HTMLElement) previousFocus = document.activeElement;
  selected.value = room; detail.value = null; detailProblem.value = null;
  if (!session.has('rooms.detail.read')) return;
  detailLoading.value = true;
  try {
    const response = await request(`/api/rooms/${room.id}?date=${encodeURIComponent(businessDate.value)}`, RoomResponseSchema, { signal: detailController.signal });
    if (sequence !== detailSequence || selected.value?.id !== room.id) return;
    detail.value = response.room;
  } catch (error: unknown) {
    if (sequence !== detailSequence) return;
    detailProblem.value = toFailure(error);
    if (detailProblem.value.httpStatus === 401 || detailProblem.value.httpStatus === 403) await session.refresh();
  } finally { if (sequence === detailSequence) detailLoading.value = false; }
}
function closeDetail() { ++detailSequence; detailController?.abort(); selected.value = null; detail.value = null; detailProblem.value = null; detailLoading.value = false; previousFocus?.focus(); }
function trapFocus(event: KeyboardEvent) {
  if (event.key === 'Escape') { closeDetail(); return; }
  if (event.key !== 'Tab') return;
  const controls = drawer.value?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [tabindex="0"]');
  const first = controls?.[0]; const last = controls?.[controls.length - 1];
  if (event.shiftKey && (document.activeElement === first || document.activeElement === drawer.value)) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
}
async function refreshAfterClosure() {
  const id = selected.value?.id; const floor = floorId.value; const date = businessDate.value;
  const sequence = ++floorSequence;
  floorController?.abort(); floorController = new AbortController();
  try {
    const response = await request(`/api/floors/${floor}/rooms?date=${encodeURIComponent(date)}`, FloorRoomsResponseSchema, { signal: floorController.signal });
    if (sequence !== floorSequence || floor !== floorId.value || date !== businessDate.value) return;
    floorData.value = response;
    const room = response.rooms.find((item) => item.id === id);
    if (room && selected.value?.id === id) await openDetail(room);
  } catch (error: unknown) { if (sequence === floorSequence) detailProblem.value = toFailure(error); }
}
watch(selected, async (value, previous) => {
  document.body.style.overflow = value ? 'hidden' : '';
  if (value && !previous) { await nextTick(); drawer.value?.focus(); }
});
watch(buildingId, loadFloors);
watch([floorId, businessDate], loadFloor);
onMounted(loadBuildings);
onBeforeUnmount(() => { ++floorSequence; ++buildingSequence; closeDetail(); floorController?.abort(); document.body.style.overflow = ''; });
</script>
<template>
  <section class="rooms-view">
    <PageHeader title="楼层房态" description="房态依据当前记录计算。人数未登记或资料矛盾时，请先核对，再办理。"><template #actions><el-button :disabled="!floorId || loading" @click="loadFloor">刷新房态</el-button></template></PageHeader>

    <div class="inventory-filters">
      <label>楼栋<select v-model="buildingId" aria-label="楼栋"><option v-if="!buildings.length" value="">暂无楼栋</option><option v-for="building in buildings" :key="building.id" :value="building.id">{{ building.name }}</option></select></label>
      <label>楼层<select v-model="floorId" aria-label="楼层"><option v-if="!floors.length" value="">暂无楼层</option><option v-for="floor in floors" :key="floor.id" :value="floor.id">{{ floor.name }}</option></select></label>
      <label>业务日期<input v-model="businessDate" type="date" aria-label="业务日期" /></label>
    </div>
    <OutcomeNotice v-if="problem" :failure="problem" />
    <p v-if="loading" role="status" class="muted">正在读取当前楼层…</p>
    <template v-if="floorData">
      <div class="floor-summary"><h2 data-testid="current-floor">{{ buildings.find((building) => building.id === buildingId)?.name }} · {{ floorData.floor.name }}</h2><p data-testid="floor-totals">{{ floorData.totals.rooms }} 间客房 · {{ floorData.totals.beds }} 张床 · {{ floorData.totals.utilityRooms }} 间非客房</p></div>
      <div class="room-legend" aria-label="房态图例"><span>可入住</span><span>已预留</span><span>已入住</span><span>待清扫</span><span>已停用</span><span>待核对</span></div>
      <FloorPlan :key="floorData.floor.id" :floor="floorData.floor" :rooms="floorData.rooms" @select="openDetail" />
    </template>
    <EmptyState v-else-if="!loading && !problem" text="请选择已维护的楼栋与楼层。" />
    <div v-if="selected" class="drawer-backdrop" @click.self="closeDetail">
      <section ref="drawer" tabindex="-1" class="room-drawer" role="dialog" aria-modal="true" :aria-label="`房间 ${selected.number}`" @keydown="trapFocus">
        <div class="page-heading"><h2>房间 {{ selected.number }}</h2><el-button @click="closeDetail">关闭详情</el-button></div>
        <p class="room-detail-state"><RoomState v-if="currentRoom" :state="currentRoom.state" /></p>
        <p>{{ selected.bedCount }} 张床 · {{ selected.kind === 'GUEST' ? '客房' : '非客房' }}</p>
        <p v-if="currentRoom">在住人数：{{ currentRoom.state.people === null ? '未登记' : currentRoom.state.people }} · 在住床位：{{ currentRoom.state.occupiedBeds === null ? '未登记' : currentRoom.state.occupiedBeds }}</p>
        <p v-if="currentRoom?.state.unknownReason" class="verification-note">{{ currentRoom.state.unknownReason }}</p>
        <ul v-if="currentRoom?.state.needsVerification" class="verification-note"><li v-for="reason in currentRoom.state.verificationReasons" :key="reason.code">{{ reason.message }}</li></ul>
        <p v-if="!session.has('rooms.detail.read')" class="muted">当前岗位仅可查看房态摘要。</p>
        <p v-if="detailLoading" role="status">正在读取房间详情…</p>
        <OutcomeNotice v-if="detailProblem" :failure="detailProblem" />
        <template v-if="selected.kind === 'GUEST' && canReadStayHistory(session.has)">
          <el-button :aria-expanded="showingHistory" @click="showingHistory = !showingHistory">{{ showingHistory ? '收起本房入住历史' : '查询本房入住历史' }}</el-button>
          <StayHistorySearch v-if="showingHistory" :key="`${session.epoch}:${selected.id}`" :target="{ roomId: selected.id }" />
        </template>
        <template v-if="detail && session.has('rooms.detail.read')">
          <dl class="room-properties"><dt>住宿性别</dt><dd>{{ genderLabels[detail.effectiveGenderPolicy] }}</dd><dt>床位编号</dt><dd>{{ detail.beds.map((bed) => bed.label).join('、') || '无床位' }}</dd><dt>门锁编码</dt><dd>{{ detail.lockCode || '未设置' }}</dd><dt>房间标签</dt><dd>{{ detail.tags.join('、') || '无' }}</dd></dl>
          <RoomClosures v-if="session.has('rooms.closure.manage') && detail.kind === 'GUEST'" :key="detail.id" :room="detail" :business-date="businessDate" @changed="refreshAfterClosure" />
          <RouterLink v-if="session.has('reservations.read') && detail.kind === 'GUEST'" class="text-link" :to="`/room-lock-checkout/${detail.id}`">房间门锁核对与待办</RouterLink>
          <RouterLink v-if="session.has('audit.read')" class="text-link" :to="`/audit/room/${detail.id}`">查看房间操作记录</RouterLink>
          <RouterLink v-if="session.has('inventory.manage')" class="text-link" :to="`/inventory?room=${detail.id}&building=${detail.buildingId}&floor=${detail.floorId}`">维护此房间</RouterLink>
        </template>
      </section>
    </div>
  </section>
</template>
