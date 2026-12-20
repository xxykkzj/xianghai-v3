<script setup lang="ts">
import HelpTip from '../ui/HelpTip.vue';
import EmptyState from '../ui/EmptyState.vue';
import { computed, onMounted, ref, shallowRef } from 'vue';
import {
    BuildingsResponseSchema,
    TeamCategoriesResponseSchema,
    ReportRangeQuerySchema,
    UsageReportResponseSchema,
    REPORT_USAGE_METRICS,
    type ReportDetail,
    type ReportExportInput,
    type ReportMetric,
    type ReportRangeQuery,
} from '@hms/contracts';
import { RequestFailure } from '../../api';
import { useLatestRead } from '../../integrations/read';
import {
    beijingToday,
    nextBusinessDate,
    reportMetricLabels,
    reportSourceLabels,
    reportTime,
    reportQueryString,
    selectDetails,
    metricText,
} from '../../reports/presentation';
import OutcomeNotice from '../OutcomeNotice.vue';
import ReportValue from './ReportValue.vue';
import ReportDetails from './ReportDetails.vue';
import ReportExport from './ReportExport.vue';
const reader = useLatestRead(UsageReportResponseSchema),
    buildings = useLatestRead(BuildingsResponseSchema),
    categories = useLatestRead(TeamCategoriesResponseSchema);
const report = computed(() => reader.value.value),
    from = ref(beijingToday().slice(0, 8) + '01'),
    to = ref(nextBusinessDate(beijingToday())),
    groupBy = ref<ReportRangeQuery['groupBy']>('NONE'),
    source = ref(''),
    teamCategoryId = ref(''),
    buildingId = ref('');
const appliedBuilding = computed(() => {
    const id = report.value?.query.buildingId;
    if (!id) return '全部楼栋';
    return `选定楼栋：${buildings.value.value?.buildings.find((building) => building.id === id)?.name ?? `名称不可用（${id}）`}`;
});
const appliedCategory = computed(() => {
    const id = report.value?.query.teamCategoryId;
    if (!id) return '全部类别';
    return `选定类别：${categories.value.value?.categories.find((category) => category.id === id)?.name ?? `名称不可用（${id}）`}`;
});
const selected = shallowRef<{ title: string; rows: ReportDetail[] } | null>(null);
const exportInput = computed<ReportExportInput | null>(() =>
    report.value ? { kind: 'USAGE', query: report.value.query } : null,
);
async function load() {
    selected.value = null;
    const parsed = ReportRangeQuerySchema.safeParse({
        from: from.value,
        to: to.value,
        groupBy: groupBy.value,
        ...(source.value ? { source: source.value } : {}),
        ...(teamCategoryId.value ? { teamCategoryId: teamCategoryId.value } : {}),
        ...(buildingId.value ? { buildingId: buildingId.value } : {}),
    });
    if (!parsed.success) {
        reader.invalidate();
        reader.failure.value = new RequestFailure(
            'rejected',
            'VALIDATION_ERROR',
            '请选择不超过366天的有效日期区间；结束日期须晚于开始日期。',
        );
        return;
    }
    await reader.load(`/api/reports/usage?${reportQueryString(parsed.data)}`);
}
function show(metric: ReportMetric, title?: string, keys?: string[]) {
    if (report.value)
        selected.value = {
            title: title ?? reportMetricLabels[metric],
            rows: selectDetails(report.value.details, metric, keys),
        };
}
onMounted(() => {
    void buildings.load('/api/buildings');
    void categories.load('/api/team-categories');
    void load();
});
</script>
<template>
    <section class="usage-report" aria-label="区间住宿统计" data-testid="usage-report">
        <div class="report-section-heading">
            <h2>区间住宿统计</h2>
            <HelpTip title="区间统计口径">人次按客档与订单去重，人晚按客档与北京时间日期去重，房晚按物理房间与日期去重。同日换房不会重复计算同一人的一晚，零晚住宿有人次、没有人晚。</HelpTip>
        </div>
        <p class="muted">按住宿日期区间核对人次、人晚与房晚。</p>
        <form class="inventory-filters report-filters" @submit.prevent="load">
            <label>统计开始日期<input v-model="from" type="date" /></label
            ><label>统计结束日期（不含）<input v-model="to" type="date" /></label>
            <label
                >分组方式<select v-model="groupBy" aria-label="分组方式">
                    <option value="NONE">不分组</option>
                    <option value="SOURCE">按来源</option>
                    <option value="TEAM_CATEGORY">按团队类别</option>
                </select></label
            >
            <label
                >统计来源<select v-model="source" aria-label="统计来源">
                    <option value="">全部来源</option>
                    <option v-for="(label, key) in reportSourceLabels" :key="key" :value="key">{{ label }}</option>
                </select></label
            >
            <label
                >统计团队类别<select v-model="teamCategoryId" aria-label="统计团队类别">
                    <option value="">全部类别</option>
                    <option
                        v-for="category in categories.value.value?.categories"
                        :key="category.id"
                        :value="category.id"
                    >
                        {{ category.name }}{{ category.archived ? '（已归档）' : '' }}
                    </option>
                </select></label
            >
            <label
                >统计楼栋<select v-model="buildingId" aria-label="统计楼栋">
                    <option value="">全部楼栋</option>
                    <option
                        v-for="building in buildings.value.value?.buildings"
                        :key="building.id"
                        :value="building.id"
                    >
                        {{ building.name }}
                    </option>
                </select></label
            >
            <el-button native-type="submit">查询区间统计</el-button>
        </form>
        <OutcomeNotice v-if="reader.failure.value" :failure="reader.failure.value" />
        <p v-if="reader.loading.value" role="status">正在读取统计；已显示的内容仍属于前次快照。</p>
        <template v-if="report">
            <div class="report-basis" data-testid="usage-basis">
                <strong>实际住宿记录</strong>
                <p>
                    已应用 {{ report.query.from }} 至 {{ report.query.to }}（不含结束日），{{
                        report.query.source ? reportSourceLabels[report.query.source] : '全部来源'
                    }}。数据截至 {{ report.actualThrough }}；未来计划不算实际使用。
                </p>
                <p>{{ appliedBuilding }} · {{ appliedCategory }}</p>
                <p>
                    生成于
                    {{ reportTime(report.generatedAt) }}（北京时间）。在住期间只累计已完成的住宿夜；未使用不计入。
                </p>
            </div>
            <div class="report-grid">
                <button
                    v-for="metric in REPORT_USAGE_METRICS"
                    :key="metric"
                    type="button"
                    class="report-metric"
                    :data-testid="`metric-${metric}`"
                    :aria-label="`${reportMetricLabels[metric]}：${metricText(report.metrics[metric])}，查看明细`"
                    @click="show(metric)"
                >
                    <span class="report-label">{{ reportMetricLabels[metric] }}</span
                    ><ReportValue :value="report.metrics[metric]" /><span class="report-open">查看明细 →</span>
                </button>
            </div>
            <section v-if="report.query.groupBy !== 'NONE'" class="report-metric-section" data-testid="report-groups">
                <h2>{{ report.query.groupBy === 'SOURCE' ? '按来源核对' : '按团队类别核对' }}</h2>
                <p class="muted">使用订单保存的类别快照。每个去重统计单位只归入一组，各组可与总计核对。</p>
                <article v-for="group in report.groups" :key="group.key" class="report-group inventory-panel">
                    <h3>{{ group.label }}</h3>
                    <div class="report-grid">
                        <button
                            v-for="metric in REPORT_USAGE_METRICS"
                            :key="metric"
                            type="button"
                            class="report-metric"
                            :aria-label="`${group.label} ${reportMetricLabels[metric]}，查看明细`"
                            @click="show(metric, `${group.label} · ${reportMetricLabels[metric]}`, group.detailKeys)"
                        >
                            <span class="report-label">{{ reportMetricLabels[metric] }}</span
                            ><ReportValue :value="group.metrics[metric]" /><span class="report-open"
                                >查看该组明细 →</span
                            >
                        </button>
                    </div>
                </article>
                <EmptyState v-if="!report.groups.length" text="此区间没有可分组的实际住宿记录。" />
            </section>
            <ReportDetails v-if="selected" :title="selected.title" :rows="selected.rows" @close="selected = null" />
        </template>
        <ReportExport :input="exportInput" kind="USAGE" :disabled="reader.loading.value || !!reader.failure.value" />
    </section>
</template>

<style scoped>
.usage-report { min-width: 0; }
.report-section-heading { display: flex; align-items: center; gap: 8px; }
.report-section-heading h2 { margin: 0; font-size: 18px; }
</style>
