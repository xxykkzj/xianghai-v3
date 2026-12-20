<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import type { ReportDetail } from '@hms/contracts';
import { reportSourceLabels } from '../../reports/presentation';
const props = defineProps<{ title: string; rows: readonly ReportDetail[]; occupiedRooms?: number | undefined; inDrawer?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const panel = ref<HTMLElement | null>(null);
async function reveal() {
    await nextTick();
    panel.value?.focus({ preventScroll: true });
    if (!props.inDrawer) panel.value?.scrollIntoView({ block: 'start' });
}
onMounted(() => {
    void reveal();
});
const page = ref(1),
    pages = computed(() => Math.max(1, Math.ceil(props.rows.length / 30)));
const shown = computed(() => props.rows.slice((page.value - 1) * 30, page.value * 30));
const known = computed(() => props.rows.reduce((total, row) => (row.amount === null ? total : total + row.amount), 0));
const unknown = computed(() => props.rows.filter((row) => row.amount === null).length);
watch(
    () => props.rows,
    () => {
        page.value = 1;
        void reveal();
    },
);
</script>
<template>
    <section
        ref="panel"
        tabindex="-1"
        class="report-details inventory-panel"
        aria-label="统计明细"
        data-testid="report-details"
    >
        <div class="page-heading">
            <h3>{{ title }} · 明细</h3>
            <el-button @click="emit('close')">关闭统计明细</el-button>
        </div>
        <p v-if="occupiedRooms !== undefined">
            同一统计快照 · 占用房间分子
            {{ occupiedRooms }} 间；每个物理房间只计一次。以下为关联住宿记录，同房记录不重复计房。
        </p>
        <p v-else>
            同一统计快照 · 已知明细合计 {{ known
            }}<span v-if="unknown"> · 未登记范围 {{ unknown }} 项，不能据此推算人数</span>
        </p>
        <p v-if="!rows.length" class="muted">此项没有符合条件的记录。</p>
        <ol v-else class="report-detail-list">
            <li v-for="row in shown" :key="`${row.metric}:${row.key}`" :data-report-key="row.key">
                <div class="report-detail-heading">
                    <strong>{{ row.roomNumber }}</strong
                    ><span>{{
                        occupiedRooms !== undefined
                            ? '关联住宿记录'
                            : row.amount === null
                              ? '未登记'
                              : `计入 ${row.amount}`
                    }}</span>
                </div>
                <p v-if="row.unknownReason" class="verification-note">{{ row.unknownReason }}</p>
                <p>
                    <span v-if="row.businessDate">{{ row.businessDate }} · </span
                    >{{ row.source ? reportSourceLabels[row.source] : '房源记录'
                    }}<span v-if="row.teamCategoryNameSnapshot"> · 类别 {{ row.teamCategoryNameSnapshot }}</span>
                </p>
                <template v-if="row.reservationLinks?.length">
                    <p v-for="link in row.reservationLinks" :key="link.id"><RouterLink :to="`/reservations/${link.id}`">核对订单 {{ link.reference }}</RouterLink></p>
                </template>
                <RouterLink v-else-if="row.reservationId" :to="`/reservations/${row.reservationId}`"
                    >核对订单 {{ row.reservationReference || '未登记编号' }}</RouterLink
                >
                <details>
                    <summary>核对记录编号</summary>
                    <dl class="report-identifiers">
                        <dt>房间</dt>
                        <dd>{{ row.roomId ?? '待分房' }}</dd>
                        <template v-if="row.personId"
                            ><dt>人员记录</dt>
                            <dd>{{ row.personId }}</dd></template
                        >
                        <dt>住宿段</dt>
                        <dd>{{ row.stayIds.length ? row.stayIds.join('、') : '无' }}</dd>
                        <dt>个人住宿</dt>
                        <dd>{{ row.occupantIds.length ? row.occupantIds.join('、') : '未建立个人住宿关系' }}</dd>
                    </dl>
                </details>
            </li>
        </ol>
        <div v-if="pages > 1" class="form-actions">
            <el-button :disabled="page === 1" @click="page--">上一页统计明细</el-button
            ><span>第 {{ page }} / {{ pages }} 页</span
            ><el-button :disabled="page === pages" @click="page++">下一页统计明细</el-button>
        </div>
    </section>
</template>
