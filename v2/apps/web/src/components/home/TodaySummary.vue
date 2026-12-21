<script setup lang="ts">
import { computed, onMounted, shallowRef, watch } from 'vue';
import { DashboardReportResponseSchema, type ReportDashboardMetric, type ReportDetail } from '@hms/contracts';
import { useSession } from '../../stores/session';
import { canVisit } from '../../route-access';
import { useLatestRead } from '../../integrations/read';
import { beijingToday, selectDetails } from '../../reports/presentation';
import OutcomeNotice from '../OutcomeNotice.vue';
import KpiStrip from '../ui/KpiStrip.vue';
import HelpTip from '../ui/HelpTip.vue';
import DetailDrawer from '../ui/DetailDrawer.vue';
import ReportDetails from '../reports/ReportDetails.vue';

const emit = defineEmits<{ 'business-date': [date: string] }>();
const metrics: readonly { key: ReportDashboardMetric; label: string }[] = [
  { key: 'PEOPLE_CURRENT', label: '当前在住' },
  { key: 'PEOPLE_PENDING_ARRIVAL', label: '待到' },
  { key: 'PEOPLE_PENDING_DEPARTURE', label: '应离未离' },
  { key: 'PEOPLE_OVERDUE', label: '逾期未退住宿' },
  { key: 'ROOMS_AVAILABLE', label: '可用房间' },
  { key: 'ROOMS_NEEDS_CLEANING', label: '待清扫房间' },
];
const session = useSession(), epoch = session.epoch;
const reader = useLatestRead(DashboardReportResponseSchema);
watch(reader.value, snapshot => {
  if (snapshot && session.epoch === epoch && session.has('reports.read'))
    emit('business-date', snapshot.query.date);
}, { flush: 'sync' });
const selected = shallowRef<{ title: string; rows: ReportDetail[] } | null>(null);
const drawerOpen = computed({
  get: () => selected.value !== null,
  set: (open: boolean) => { if (!open) selected.value = null; },
});
function showDetails(key: ReportDashboardMetric, title: string) {
  const snapshot = reader.value.value;
  if (snapshot && session.epoch === epoch && session.has('reports.read'))
    selected.value = { title, rows: selectDetails(snapshot.details, key) };
}
const items = computed(() => {
  const snapshot = reader.value.value;
  return snapshot ? metrics.map(({ key, label }) => ({
    label, value: snapshot.metrics[key].value, onClick: () => showDetails(key, label),
  })) : [];
});
const uncertain = computed(() => {
  const snapshot = reader.value.value;
  return snapshot ? metrics.filter(({ key }) => snapshot.metrics[key].value === null)
    .map(metric => ({ ...metric, value: snapshot.metrics[metric.key] })) : [];
});
async function refresh() {
  selected.value = null;
  reader.value.value = null;
  if (session.epoch === epoch && session.has('reports.read'))
    await reader.load(`/api/reports/dashboard?date=${beijingToday()}`);
}
watch([() => session.epoch, () => session.has('reports.read')], () => {
  reader.invalidate();
  reader.value.value = null;
  reader.failure.value = null;
  selected.value = null;
}, { flush: 'sync' });
onMounted(() => { void refresh(); });
</script>

<template>
  <section class="today-summary" data-testid="today-summary" aria-label="今日数字" :aria-busy="reader.loading.value">
    <p v-if="reader.loading.value" class="muted" role="status">正在读取今日数字…</p>
    <OutcomeNotice v-if="reader.failure.value" :failure="reader.failure.value" />
    <template v-if="reader.value.value">
      <KpiStrip :items="items"><template #action><RouterLink v-if="canVisit('/reports', session.has)" to="/reports">完整统计</RouterLink></template></KpiStrip>
      <div v-if="uncertain.length" class="today-unknowns">
        <div v-for="metric in uncertain" :key="metric.key" :data-testid="`today-unknown-${metric.key}`">
          <span>{{ metric.label }}：<template v-if="metric.value.knownValue">已登记 {{ metric.value.knownValue }} 人，另有 </template>{{ metric.value.unknownCount }} 间按房登记，人数未登记</span>
          <HelpTip :title="`${metric.label}说明`">
            <p>按房登记的房间没有住客人数，无法计算总人数。</p>
            <p v-for="reason in metric.value.unknownReasons" :key="reason">{{ reason }}</p>
          </HelpTip>
        </div>
      </div>
      <p class="muted today-basis" data-testid="today-summary-basis">{{ reader.value.value.query.date }} · 北京时间 · 同一统计快照</p>
      <p class="muted today-basis">逾期未退住宿按计划离店日统计人数，台账的逾期未收按房卡到期日统计批次。</p>
    </template>
    <div class="today-refresh"><el-button size="small" :loading="reader.loading.value" @click="refresh">刷新今日数字</el-button></div>
    <DetailDrawer v-model="drawerOpen" :title="selected ? `${selected.title} · 明细` : '统计明细'">
      <ReportDetails v-if="selected" :title="selected.title" :rows="selected.rows" in-drawer @close="drawerOpen = false" />
    </DetailDrawer>
  </section>
</template>

<style scoped>
.today-summary { min-width: 0; }
.today-unknowns { display: flex; flex-wrap: wrap; gap: 4px 16px; margin-top: 4px; color: var(--temple-muted); font-size: 12px; }
.today-unknowns > div { display: flex; align-items: center; gap: 4px; }
.today-basis { margin: 4px 0 0; font-size: 12px; }
.today-refresh { display: flex; justify-content: flex-end; margin-top: 4px; }
.today-refresh .el-button { min-height: 24px; }
</style>
