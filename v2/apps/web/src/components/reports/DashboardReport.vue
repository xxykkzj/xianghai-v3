<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue';
import {
    BuildingsResponseSchema,
    DashboardReportResponseSchema,
    ReportQuerySchema,
    type ReportDashboardMetricSchema,
    type ReportDetail,
    type ReportExportInput,
    type ReportValue as MetricValue,
} from '@hms/contracts';
import { RequestFailure } from '../../api';
import { useSession } from '../../stores/session';
import { useLatestRead } from '../../integrations/read';
import {
    beijingToday,
    dashboardPeopleMetrics,
    metricText,
    occupancyText,
    reportMetricLabels,
    reportTemporalLabels,
    reportTime,
    reportQueryString,
    selectDetails,
} from '../../reports/presentation';
import OutcomeNotice from '../OutcomeNotice.vue';
import HelpTip from '../ui/HelpTip.vue';
import ReportValue from './ReportValue.vue';
import ReportDetails from './ReportDetails.vue';
import ReportExport from './ReportExport.vue';
type Metric = ReturnType<typeof ReportDashboardMetricSchema.parse>;
type MetricRow = { key: Metric; label: string; value: MetricValue };
const session = useSession();
const reader = useLatestRead(DashboardReportResponseSchema),
    catalog = useLatestRead(BuildingsResponseSchema);
const report = computed(() => reader.value.value),
    date = ref(beijingToday()),
    buildingId = ref('');
const appliedBuilding = computed(() => {
    const id = report.value?.query.buildingId;
    if (!id) return '全部楼栋';
    const name = catalog.value.value?.buildings.find((building) => building.id === id)?.name;
    return `选定楼栋：${name ?? `名称不可用（${id}）`}`;
});
const selected = shallowRef<{ title: string; rows: ReportDetail[]; occupiedRooms?: number } | null>(null);
const exportInput = computed<ReportExportInput | null>(() =>
    report.value ? { kind: 'DASHBOARD', query: report.value.query } : null,
);
const sections = computed<{ title: string; keys: Metric[] }[]>(() => [
    {
        title: '房间',
        keys: [
            'ROOMS_TOTAL',
            'ROOMS_IN_HOUSE',
            'ROOMS_AVAILABLE',
            'ROOMS_HELD',
            'ROOMS_NEEDS_CLEANING',
            'ROOMS_CLOSED',
            'ROOMS_MAINTENANCE',
            'ROOMS_NEEDS_VERIFICATION',
        ],
    },
    { title: '床位', keys: ['BEDS_TOTAL', 'BEDS_AVAILABLE', 'BEDS_OCCUPIED'] },
    { title: '人数', keys: dashboardPeopleMetrics(report.value?.temporalBasis ?? 'ACTUAL_NOW') },
    { title: '计划住宿人数', keys: ['PEOPLE_TONIGHT', 'PEOPLE_FUTURE'] },
]);
function label(key: Metric) {
    if (report.value?.temporalBasis === 'PLANNED') {
        if (key === 'PEOPLE_CURRENT') return '计划在住人数';
        if (key === 'BEDS_OCCUPIED') return '计划占用床位';
        if (key === 'ROOMS_IN_HOUSE') return '预计在住房间';
        if (key === 'PEOPLE_ARRIVING') return '计划到达人数';
        if (key === 'PEOPLE_DEPARTING') return '计划离开人数';
    }
    if (report.value?.temporalBasis === 'ACTUAL_DAY_END' && key === 'PEOPLE_CURRENT') return '日终在住人数';
    return reportMetricLabels[key];
}
async function load() {
    selected.value = null;
    const parsed = ReportQuerySchema.safeParse({
        date: date.value,
        ...(buildingId.value ? { buildingId: buildingId.value } : {}),
    });
    if (!parsed.success) {
        reader.invalidate();
        reader.failure.value = new RequestFailure('rejected', 'VALIDATION_ERROR', '请选择有效的统计日期。');
        return;
    }
    const query = reportQueryString(parsed.data);
    await reader.load(`/api/reports/dashboard?${query}`);
}
function show(key: Metric) {
    if (report.value) selected.value = { title: label(key), rows: selectDetails(report.value.details, key) };
}
function metricRows(keys: Metric[]): MetricRow[] {
    return report.value ? keys.map((key) => ({ key, label: label(key), value: report.value!.metrics[key] })) : [];
}
function showRow(row: MetricRow) {
    show(row.key);
}
function rowClassName({ row }: { row: MetricRow }) {
    return row.value.value === 0 ? 'report-zero-row' : '';
}
function showOccupancy() {
    if (!report.value) return;
    const keys = new Set(report.value.roomOccupancy.detailKeys);
    selected.value = {
        title: '入住率分子：实际或计划占用房间',
        occupiedRooms: report.value.roomOccupancy.occupiedRooms,
        rows: report.value.details.filter((row) => keys.has(row.key)),
    };
}
onMounted(() => {
    void catalog.load('/api/buildings');
    void load();
});
</script>
<template>
    <section class="report-dashboard" aria-label="当日概况" data-testid="dashboard-report">
        <h2>当日概况</h2>
        <form class="inventory-filters report-filters" @submit.prevent="load">
            <label>统计日期<input v-model="date" type="date" /></label
            ><label
                >统计楼栋<select v-model="buildingId" aria-label="统计楼栋">
                    <option value="">全部楼栋</option>
                    <option v-for="building in catalog.value.value?.buildings" :key="building.id" :value="building.id">
                        {{ building.name }}
                    </option>
                </select></label
            ><el-button native-type="submit">查询工作台统计</el-button>
        </form>
        <OutcomeNotice v-if="reader.failure.value" :failure="reader.failure.value" />
        <p v-if="reader.loading.value" role="status">正在读取统计；已显示的内容仍属于前次快照。</p>
        <template v-if="report">
            <div class="report-basis" data-testid="report-basis">
                <strong>{{ reportTemporalLabels[report.temporalBasis] }}</strong>
                <span>已应用日期 {{ report.query.date }} · {{ appliedBuilding }}</span>
                <span>生成于 {{ reportTime(report.generatedAt) }}（北京时间），指标与明细来自同一快照。</span>
            </div>
            <p v-if="report.temporalBasis === 'ACTUAL_NOW' && report.query.buildingId && report.unallocatedPendingArrivals" class="muted" data-testid="unallocated-pending-note">
                全院另有仅待分房的待到预约，未计入本楼：<ReportValue :value="report.unallocatedPendingArrivals" />
                同一客档已在任一楼栋计入待到时，不在此重复计人。
            </p>
            <div class="report-sections">
                <section v-for="section in sections" :key="section.title" class="report-metric-section">
                    <div class="report-section-heading">
                        <h3>{{ section.title }}</h3>
                        <HelpTip v-if="section.title === '人数'" title="人数统计口径">
                            <p>按客档记录去重，不按姓名相加。按房住宿的名单不代表实际人数；未登记时保留已知小计和原因。</p>
                            <p data-testid="arrival-departure-basis">
                                <template v-if="report.temporalBasis === 'PLANNED'">计划到达、计划离开按所选日期的有效住宿计划统计。</template>
                                <template v-else>已到店、已离店只计所选日期已实际办理的人，尚待办理的人不计入这两个数字。</template>
                                <template v-if="report.temporalBasis === 'ACTUAL_NOW'">
                                    待到是计划今天入住、还没实际入住的人，全院包括待分房有效预约；应离未离是已经实际入住、计划今天离店、还没退房的人。分别按客档去重，按房或无登记预约显示未登记。同人不同订单仍可能分别有已到与待到事项，两个数字不能简单相加。
                                </template>
                                <template v-if="session.has('reservations.read')">
                                    <RouterLink to="/#frontdesk-worklist">查看今日前台待办</RouterLink>中的待入住、计划离开清单；待办独立于本次统计日期和楼栋筛选。
                                </template>
                            </p>
                        </HelpTip>
                        <HelpTip v-if="section.title === '计划住宿人数'" title="计划住宿人数统计口径">
                            <p data-testid="planned-stay-basis">
                                当晚与统计日期之后七天均按当前保存的住宿计划预测，不代表实际入住或当时的历史预测记录。
                                后七天总数统计期间内有住宿计划的人，按客档跨七天去重，不是预计新到达人数，也不等于逐日人数相加。
                            </p>
                        </HelpTip>
                    </div>
                    <el-table
                        :data="metricRows(section.keys)"
                        row-key="key"
                        size="small"
                        :row-class-name="rowClassName"
                        @row-click="showRow"
                    >
                        <el-table-column prop="label" label="指标" min-width="108" />
                        <el-table-column label="数值" min-width="108">
                            <template #default="{ row }"><ReportValue :value="row.value" /></template>
                        </el-table-column>
                        <el-table-column label="明细" width="96">
                            <template #default="{ row }">
                                <el-button
                                    link
                                    :data-testid="'metric-' + row.key"
                                    :aria-label="row.label + '：' + metricText(row.value) + '，查看明细'"
                                    @click.stop="show(row.key)"
                                >查看明细</el-button>
                            </template>
                        </el-table-column>
                    </el-table>
                </section>
            </div>
            <section class="report-occupancy inventory-panel" data-testid="room-occupancy">
                <h3>{{ report.temporalBasis === 'PLANNED' ? '计划房间占用率' : '房间入住率' }}</h3>
                <button type="button" class="report-ratio" @click="showOccupancy">
                    {{ occupancyText(report.roomOccupancy.ratio) }} · 查看占用明细
                </button>
                <p>
                    占用 {{ report.roomOccupancy.occupiedRooms }} 间 ÷ 客房
                    {{ report.roomOccupancy.totalRooms }} 间；停用状态不会抹去真实占用事实。<span
                        v-if="report.roomOccupancy.ratio === null"
                        >没有可计入的客房，入住率不适用。</span
                    >
                </p>
                <el-button @click="show('ROOMS_TOTAL')">核对客房总数</el-button>
            </section>
            <section class="report-metric-section">
                <div class="report-section-heading"><h3>后七天每日计划住宿人数</h3></div>
                <table class="report-week" aria-label="后七天每日计划住宿人数">
                    <thead><tr><th v-for="day in report.future" :key="day.date" scope="col" :title="day.date">{{ day.date.slice(5) }}</th></tr></thead>
                    <tbody><tr>
                        <td v-for="day in report.future" :key="day.date">
                            <button
                                type="button"
                                :data-testid="'forecast-' + day.date"
                                :aria-label="day.date + '计划住宿人数：' + metricText(day.people) + '，查看明细'"
                                @click="selected = { title: day.date + '计划住宿人数', rows: day.details }"
                            ><ReportValue :value="day.people" /><span class="report-week-open">明细</span></button>
                        </td>
                    </tr></tbody>
                </table>
            </section>
            <ReportDetails
                v-if="selected"
                :title="selected.title"
                :rows="selected.rows"
                :occupied-rooms="selected.occupiedRooms"
                @close="selected = null"
            />
        </template>
        <ReportExport
            :input="exportInput"
            kind="DASHBOARD"
            :disabled="reader.loading.value || !!reader.failure.value"
        />
    </section>
</template>

<style scoped>
.report-dashboard { min-width: 0; }
.report-dashboard h2 { margin: 0 0 var(--space-3); font-size: 18px; }
.report-basis { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); font-size: 13px; padding: var(--space-3); }
.report-basis span { overflow-wrap: anywhere; }
.report-sections { display: grid; gap: var(--space-4); margin-top: var(--space-4); }
.report-section-heading { display: flex; align-items: center; gap: var(--space-2); margin-bottom: var(--space-2); }
.report-section-heading h3 { margin: 0; font-size: 16px; }
.report-metric-section { min-width: 0; margin: var(--space-4) 0; }
.report-sections .report-metric-section { margin: 0; }
.report-dashboard :deep(.el-table) { --el-table-header-text-color: var(--temple-muted); }
.report-dashboard :deep(.el-table .cell) { padding: 8px; overflow-wrap: anywhere; line-height: 1.5; }
.report-dashboard :deep(.el-table__row) { cursor: pointer; }
.report-dashboard :deep(.report-zero-row) { color: var(--temple-muted); }
.report-dashboard :deep(.report-number) { display: inline; font-size: 16px; line-height: 1.5; }
.report-dashboard :deep(.report-unknown) { font-size: 12px; gap: 2px; overflow-wrap: anywhere; }
.report-occupancy { margin: var(--space-4) 0; }
.report-week { table-layout: fixed; width: 100%; border-collapse: collapse; background: var(--temple-paper); font-size: 13px; }
.report-week th, .report-week td { padding: var(--space-2) 2px; text-align: center; border: 1px solid var(--temple-line); vertical-align: top; overflow-wrap: anywhere; }
.report-week button { width: 100%; padding: 2px; border: 0; background: transparent; color: var(--temple-ink); font: inherit; cursor: pointer; overflow-wrap: anywhere; }
.report-week button:hover { background: var(--temple-blue-soft); }
.report-week button:focus-visible { outline: 2px solid var(--temple-blue); outline-offset: 1px; }
.report-week-open { display: block; color: var(--temple-blue); margin-top: 4px; font-size: 12px; }
@media (min-width: 1100px) { .report-sections { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 767px) { .report-week { font-size: 11px; } .report-week :deep(.report-number) { font-size: 13px; } .report-week :deep(.report-unknown) { font-size: 10px; } }
</style>
