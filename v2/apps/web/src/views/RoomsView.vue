<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import EmptyState from '../components/ui/EmptyState.vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { BuildingsResponseSchema, FloorsResponseSchema, type RoomSummarySchema } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../api';
import { useSession } from '../stores/session';
import { genderLabels } from '../inventory/presentation';
import { useFloorRefresh } from '../inventory/floor-refresh';
import { initialBuilding, initialFloor, lastLocation, rememberFloor } from '../inventory/location';
import RoomCurrent from '../components/RoomCurrent.vue';
import { useRoomDetail } from '../inventory/room-detail';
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
const buildingId = ref(''); const floorId = ref('');
const { businessDate, selectBusinessDate, floorData, floorProblem, loading, updatedTime, loadFloor, resetFloor, startAutoRefresh } = useFloorRefresh(floorId, session.refresh);
const canReadDetail = () => session.has('rooms.detail.read');
const { selected, detail, detailProblem, detailLoading, openDetail: selectRoom, closeDetail } = useRoomDetail(floorData, businessDate, canReadDetail, session.refresh);
const dateInput = computed({
  get: () => businessDate.value,
  set: (date: string) => {
    if (date !== businessDate.value) closeDetail();
    selectBusinessDate(date);
  },
});
const problem = shallowRef<RequestFailure | null>(null);
const drawer = ref<HTMLElement | null>(null);
const showingHistory = ref(false);
watch(() => selected.value?.id, () => { showingHistory.value = false; });
let previousFocus: HTMLElement | null = null;
let buildingSequence = 0;
const entry = new URLSearchParams(window.location.search);
let preference = entry.has('room') ? { buildingId: entry.get('building') ?? '', floorId: entry.get('floor') ?? '' } : lastLocation();
let entryRoom = entry.get('room');
watch(floorData, snapshot => {
  if (!snapshot || !entryRoom) return;
  const target = snapshot.rooms.find(room => room.id === entryRoom);
  entryRoom = null;
  if (target) openDetail(target);
});

async function loadBuildings() {
  try {
    buildings.value = (await request('/api/buildings', BuildingsResponseSchema)).buildings.filter((item) => !item.archived);
    buildingId.value = initialBuilding(buildings.value, preference)?.id ?? '';
  } catch (error: unknown) { problem.value = toFailure(error); }
}
async function loadFloors() {
  const sequence = ++buildingSequence;
  closeDetail(); floorId.value = ''; floors.value = []; resetFloor();
  if (!buildingId.value) return;
  problem.value = null;
  try {
    const response = await request(`/api/buildings/${buildingId.value}/floors`, FloorsResponseSchema);
    if (sequence !== buildingSequence) return;
    floors.value = response.floors.filter((item) => !item.archived);
    const building = buildings.value.find(item => item.id === buildingId.value);
    if (building) floorId.value = initialFloor(building, floors.value, preference);
  } catch (error: unknown) { if (sequence === buildingSequence) problem.value = toFailure(error); }
}
function openDetail(room: Summary) {
  if (!selected.value && document.activeElement instanceof HTMLElement) previousFocus = document.activeElement;
  void selectRoom(room);
}
function restoreFocus() {
  previousFocus?.focus();
  previousFocus = null;
}
function trapFocus(event: KeyboardEvent) {
  if (event.key === 'Escape') { closeDetail(); return; }
  if (event.key !== 'Tab') return;
  const controls = drawer.value?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [tabindex="0"]');
  const first = controls?.[0]; const last = controls?.[controls.length - 1];
  if (event.shiftKey && (document.activeElement === first || document.activeElement === drawer.value)) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
}
async function refreshAfterClosure() {
  const room = detail.value;
  const response = await loadFloor();
  if (!response && detail.value === room && floorProblem.value) detailProblem.value = floorProblem.value;
}
watch(() => !!selected.value, async (open) => {
  document.body.style.overflow = open ? 'hidden' : '';
  if (open) { await nextTick(); drawer.value?.focus(); }
  else restoreFocus();
});
watch(buildingId, loadFloors);
watch(floorId, id => {
  closeDetail();
  if (!id) return;
  preference = { buildingId: buildingId.value, floorId: id };
  rememberFloor(buildingId.value, id);
});
onMounted(startAutoRefresh);
onMounted(loadBuildings);
onBeforeUnmount(() => { ++buildingSequence; restoreFocus(); document.body.style.overflow = ''; });
</script>
<template>
  <section class="rooms-view">
    <PageHeader title="楼层房态" help="房态依据当前记录计算。人数未登记或资料矛盾时，请先核对，再办理。"><template #actions><el-button :disabled="!floorId || loading" @click="loadFloor">刷新房态</el-button></template></PageHeader>

    <div class="inventory-filters">
      <label>楼栋<select v-model="buildingId" aria-label="楼栋"><option v-if="!buildings.length" value="">暂无楼栋</option><option v-for="building in buildings" :key="building.id" :value="building.id">{{ building.name }}</option></select></label>
      <label>楼层<select v-model="floorId" aria-label="楼层"><option v-if="!floors.length" value="">暂无楼层</option><option v-for="floor in floors" :key="floor.id" :value="floor.id">{{ floor.name }}</option></select></label>
      <label>业务日期<input v-model="dateInput" type="date" aria-label="业务日期" /></label>
    </div>
    <OutcomeNotice v-if="problem" :failure="problem" />
    <OutcomeNotice v-else-if="floorProblem && !floorData" :failure="floorProblem" />
    <p v-if="loading && !floorData" role="status" class="muted">正在读取当前楼层…</p>
    <template v-if="floorData">
      <p v-if="floorProblem" class="verification-note" role="status">刷新失败，显示的是 {{ updatedTime.slice(0, 5) }} 的状态</p>
      <div class="floor-summary"><h2 data-testid="current-floor">{{ buildings.find((building) => building.id === buildingId)?.name }} · {{ floorData.floor.name }}</h2><p class="muted">更新于 {{ updatedTime }}</p><p data-testid="floor-totals">{{ floorData.totals.rooms }} 间客房 · {{ floorData.totals.beds }} 张床 · {{ floorData.totals.utilityRooms }} 间非客房</p></div>
      <FloorPlan :key="floorData.floor.id" :floor="floorData.floor" :rooms="floorData.rooms" @select="openDetail" />
    </template>
    <EmptyState v-else-if="!loading && !problem && !floorProblem" text="请选择已维护的楼栋与楼层。" />
    <div v-if="selected" class="drawer-backdrop" @click.self="closeDetail">
      <section ref="drawer" tabindex="-1" class="room-drawer" role="dialog" aria-modal="true" :aria-label="`房间 ${selected.number}`" @keydown="trapFocus">
        <div class="page-heading"><h2>房间 {{ selected.number }}</h2><el-button @click="closeDetail">关闭详情</el-button></div>
        <p class="room-detail-state"><RoomState :state="selected.state" /></p>
        <RoomCurrent v-if="detail?.current && !detailProblem && canReadDetail()" :key="detail.id" :room="detail" :current="detail.current" :initial-batch="entry.get('batch')" />
        <p>{{ selected.bedCount }} 张床 · {{ selected.kind === 'GUEST' ? '客房' : '非客房' }}</p>
        <p>在住人数：{{ selected.state.people === null ? '未登记' : selected.state.people }} · 在住床位：{{ selected.state.occupiedBeds === null ? '未登记' : selected.state.occupiedBeds }}</p>
        <p v-if="selected.state.unknownReason" class="verification-note">{{ selected.state.unknownReason }}</p>
        <ul v-if="selected.state.needsVerification" class="verification-note"><li v-for="reason in selected.state.verificationReasons" :key="reason.code">{{ reason.message }}</li></ul>
        <p v-if="!canReadDetail()" class="muted">当前岗位仅可查看房态摘要。</p>
        <p v-if="detailLoading" role="status">正在读取房间详情…</p>
        <OutcomeNotice v-if="detailProblem" :failure="detailProblem" />
        <template v-if="selected.kind === 'GUEST' && canReadStayHistory(session.has)">
          <el-button :aria-expanded="showingHistory" @click="showingHistory = !showingHistory">{{ showingHistory ? '收起本房入住历史' : '查询本房入住历史' }}</el-button>
          <StayHistorySearch v-if="showingHistory" :key="`${session.epoch}:${selected.id}`" :target="{ roomId: selected.id }" />
        </template>
        <template v-if="detail && canReadDetail()">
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
<style scoped>
@media (min-width: 768px) {
  .inventory-filters { padding: 10px 14px; margin-bottom: 12px; }
  .inventory-filters label { flex-direction: row; align-items: center; white-space: nowrap; gap: 10px; }
  .inventory-filters select, .inventory-filters input { min-height: 34px; padding-block: 5px; }
  .floor-summary { margin-bottom: 8px; justify-content: flex-start; }
  .floor-summary p { font-size: 13px; }
  .floor-summary .muted { order: 1; margin-left: auto; }
}
</style>
