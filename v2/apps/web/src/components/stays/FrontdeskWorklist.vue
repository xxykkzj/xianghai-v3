<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import { StayWorklistResponseSchema, type StayWorkKindSchema } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../../api';
import { useSession } from '../../stores/session';
import { shortReference } from '../../reservations/short-reference';
import OutcomeNotice from '../OutcomeNotice.vue';
type WorkItem = ReturnType<typeof StayWorklistResponseSchema.parse>['items'][number];
type WorkKind = ReturnType<typeof StayWorkKindSchema.parse>;
const session = useSession(), epoch = session.epoch;
const route = useRoute(), panel = ref<HTMLElement | null>(null);
let anchorShown = false;
const data = shallowRef<ReturnType<typeof StayWorklistResponseSchema.parse> | null>(null);
const failure = shallowRef<RequestFailure | null>(null), loading = ref(false);
let sequence = 0, alive = true, controller: AbortController | null = null;
const kind = ref<WorkKind>('ARRIVAL'), pageSize = ref('100');
const after = ref<string | null>(null), previous = ref<(string | null)[]>([]);
const categories: { value: WorkKind; label: string }[] = [
  { value: 'ARRIVAL', label: '今日待入住' },
  { value: 'DEPARTURE', label: '今日计划离开' },
  { value: 'OVERDUE', label: '逾期未退' },
  { value: 'NO_SHOW_BLOCKED', label: '未到需处理' },
  { value: 'PENDING_RETURN', label: '原卡待收回' },
];
const categoryTitle = computed(() => categories.find(category => category.value === kind.value)?.label);
const mobile = ref(false);
let media: MediaQueryList | undefined;
function updateSize() { mobile.value = media?.matches ?? false; }
const active = (current: number) => alive && current === sequence && session.epoch === epoch && session.has('reservations.read');
const rowKey = (item: WorkItem) => `${item.stayId}:${item.kind}:${item.person?.occupantId ?? 'room'}`;
const rowTestId = (item: WorkItem) => `work-item-${item.stayId}-${item.kind}-${item.person?.occupantId ?? 'room'}`;
async function revealAnchor() {
  const current = sequence;
  if (route.hash !== '#frontdesk-worklist' || anchorShown || !data.value || !active(current)) return;
  await nextTick();
  if (route.hash !== '#frontdesk-worklist' || !active(current)) return;
  anchorShown = true;
  panel.value?.focus({ preventScroll: true });
  panel.value?.scrollIntoView({ block: 'start' });
}
async function load(cursor: string | null = null, history: (string | null)[] = []) {
  const current = ++sequence;
  controller?.abort(); controller = new AbortController();
  failure.value = null; data.value = null;
  if (!active(current)) { loading.value = false; return; }
  loading.value = true;
  const query = new URLSearchParams({ limit: pageSize.value, kind: kind.value });
  if (cursor) query.set('after', cursor);
  try {
    const result = await request(`/api/stay-worklist?${query}`, StayWorklistResponseSchema, { signal: controller.signal });
    if (active(current)) { data.value = result; after.value = cursor; previous.value = history; void revealAnchor(); }
  } catch (error: unknown) {
    if (active(current)) {
      failure.value = toFailure(error);
      if ([401, 403].includes(failure.value.httpStatus ?? 0)) await session.refresh();
    }
  } finally { if (active(current)) loading.value = false; }
}
function refresh() { after.value = null; previous.value = []; void load(); }
function next() { if (data.value?.nextCursor) void load(data.value.nextCursor, [...previous.value, after.value]); }
function back() { if (previous.value.length) void load(previous.value.at(-1) ?? null, previous.value.slice(0, -1)); }
watch(() => route.hash, () => { anchorShown = false; void revealAnchor(); });
watch([() => session.epoch, () => session.has('reservations.read')], () => {
  ++sequence; controller?.abort(); data.value = null; failure.value = null; loading.value = false;
}, { flush: 'sync' });
onMounted(() => {
  media = window.matchMedia('(max-width: 767px)');
  updateSize(); media.addEventListener('change', updateSize); refresh();
});
onBeforeUnmount(() => { alive = false; ++sequence; controller?.abort(); media?.removeEventListener('change', updateSize); });
</script>

<template>
  <section ref="panel" id="frontdesk-worklist" data-testid="frontdesk-worklist" tabindex="-1" class="frontdesk-worklist" :aria-busy="loading">
    <div class="roster-heading">
      <h2>前台待办</h2>
      <div class="form-actions">
        <RouterLink to="/key-cards">房卡清单</RouterLink>
        <RouterLink v-if="session.has('stay.settings.manage')" to="/stay-settings">住宿规则</RouterLink>
        <el-button :loading="loading" @click="refresh">刷新待办</el-button>
      </div>
    </div>
    <div class="worklist-controls">
      <el-segmented v-model="kind" :options="categories" :direction="mobile ? 'vertical' : 'horizontal'" aria-label="待办类别" @change="refresh" />
      <label>每页待办数量 <select v-model="pageSize" aria-label="每页待办数量" @change="refresh"><option value="20">20 项</option><option value="100">100 项</option></select></label>
    </div>
    <h3 class="worklist-category">{{ categoryTitle }}</h3>
    <p v-if="loading" role="status">正在读取待办…</p>
    <OutcomeNotice v-if="failure" :failure="failure" />
    <el-table :data="data?.items ?? []" :row-key="rowKey" class="worklist-table" data-testid="worklist-table" :empty-text="loading ? '正在读取待办…' : failure ? '待办尚未读取，请重新读取。' : '本页无此类待办'">
      <el-table-column v-if="mobile" type="expand" width="32">
        <template #default="{ row }">
          <dl class="worklist-expanded">
            <dt>订单</dt><dd class="identifier">{{ row.reservationReference }}</dd>
            <dt>日期</dt><dd>{{ row.during.from }} 至 {{ row.during.to }}</dd>
            <dt>说明</dt><dd>{{ row.message }}</dd>
          </dl>
        </template>
      </el-table-column>
      <el-table-column label="房号" :width="mobile ? 80 : undefined" min-width="80">
        <template #default="{ row }"><span :data-testid="rowTestId(row)">{{ row.roomNumber }}</span></template>
      </el-table-column>
      <el-table-column label="住客" min-width="120">
        <template #default="{ row }">
          <span v-if="row.person" data-testid="work-person">{{ row.kind === 'OVERDUE' || row.kind === 'DEPARTURE' ? '仍在住：' : '待核对人员：' }}{{ row.person.name }}</span>
          <template v-else><span>整间预订</span><small class="muted">{{ row.mode === 'ROOM_BLOCK' ? '人数未登记' : '房间房卡待办' }}</small></template>
        </template>
      </el-table-column>
      <el-table-column v-if="!mobile" label="订单" width="136">
        <template #default="{ row }"><span class="identifier" :title="row.reservationReference">{{ shortReference(row.reservationReference) }}</span></template>
      </el-table-column>
      <el-table-column v-if="!mobile" label="日期" width="192">
        <template #default="{ row }">{{ row.during.from }} 至 {{ row.during.to }}</template>
      </el-table-column>
      <el-table-column v-if="!mobile" label="说明" min-width="160">
        <template #default="{ row }">{{ row.message }}</template>
      </el-table-column>
      <el-table-column label="办理" width="72">
        <template #default="{ row }"><RouterLink :to="`/reservations/${row.reservationId}#stay-${row.stayId}`">办理</RouterLink></template>
      </el-table-column>
    </el-table>
    <template v-if="data">
      <p class="muted worklist-note">本页数量不代表今日总数。请按类别筛选，并继续翻页查看其余待办。</p>
      <p class="muted worklist-note">业务日期 {{ data.businessDate }} · 北京时间。逾期实际住宿在办理前持续保留；人数未登记的房间单独列示。</p>
      <div class="form-actions" aria-label="待办分页">
        <el-button :disabled="loading || !previous.length" @click="back">上一页待办</el-button>
        <span role="status">第 {{ previous.length + 1 }} 页 · 本页 {{ data.items.length }} 项{{ data.nextCursor ? ' · 后面还有待办' : ' · 已到最后一页' }}</span>
        <el-button :disabled="loading || !data.nextCursor" @click="next">下一页待办</el-button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.frontdesk-worklist { min-width: 0; }
.worklist-controls { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; }
.worklist-category { margin: 8px 0; font-size: 14px; }
.worklist-note { margin: 8px 0; font-size: 12px; }
.worklist-table small { display: block; }
.worklist-table { --el-table-header-text-color: var(--temple-muted); }
.worklist-table :deep(.cell) { white-space: normal; overflow-wrap: anywhere; line-height: 1.5; }
.worklist-table :deep(.el-table__cell) { padding: 8px 0; }
.worklist-expanded { margin: 8px 16px; font-size: 12px; overflow-wrap: anywhere; }
@media (max-width: 767px) {
  .worklist-controls .el-segmented { width: 100%; }
  .worklist-table { font-size: 12px; }
  .worklist-table :deep(.el-table__cell) { padding: 6px 0; }
  .worklist-table :deep(.cell) { padding: 0 6px; }
}
</style>
