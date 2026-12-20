<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { ReportExportResponseSchema, ReportOperationReceiptSchema, type ReportExportInput } from '@hms/contracts';
import { RequestFailure, toFailure, type RequestFailure as Failure } from '../../api';
import { useProtectedOperation } from '../../reservations/operation';
import { useSession } from '../../stores/session';
import { downloadReport, saveReportBlob } from '../../reports/download';
import { reportTime } from '../../reports/presentation';
import OutcomeNotice from '../OutcomeNotice.vue';
const props = defineProps<{ input: ReportExportInput | null; kind: ReportExportInput['kind']; disabled?: boolean }>();
const session = useSession(),
    epoch = session.epoch;
const result = shallowRef<ReturnType<typeof ReportExportResponseSchema.parse> | null>(null),
    failure = shallowRef<Failure | null>(null),
    downloading = ref(false),
    downloaded = ref(false);
let alive = true,
    controller: AbortController | null = null;
const active = () => alive && epoch === session.epoch && session.has('reports.export');
const operation = useProtectedOperation(
    `report-export:${props.kind}`,
    async (body) => {
        result.value = ReportExportResponseSchema.parse(body);
        downloaded.value = false;
        operation.success.value = '报表快照已生成，请下载核对。恢复出的原快照不会随当前筛选改变。';
    },
    { url: (key) => `/api/reports/operations/${key}`, schema: ReportOperationReceiptSchema },
);
const problem = computed(() => {
    const value = operation.failure.value;
    return value?.kind === 'unknown'
        ? new RequestFailure(
              'unknown',
              value.code,
              '报表生成结果尚未确认。请用原请求核对，勿重复生成。',
              value.requestId,
              value.httpStatus,
              value.details,
          )
        : value;
});
async function generate() {
    if (!props.input || !active()) return;
    result.value = null;
    downloaded.value = false;
    failure.value = null;
    await operation.run('/api/reports/exports', props.input, ReportExportResponseSchema);
}
async function download() {
    if (!result.value || !active() || downloading.value) return;
    controller?.abort();
    controller = new AbortController();
    downloading.value = true;
    failure.value = null;
    downloaded.value = false;
    try {
        downloaded.value = await downloadReport(result.value, active, saveReportBlob, controller.signal);
    } catch (error: unknown) {
        if (!active()) return;
        failure.value = toFailure(error);
        if ([401, 403].includes(failure.value.httpStatus ?? 0)) {
            result.value = null;
            await session.refresh();
        }
    } finally {
        if (alive) downloading.value = false;
    }
}
onBeforeUnmount(() => {
    alive = false;
    controller?.abort();
    result.value = null;
});
</script>
<template>
    <section v-if="session.has('reports.export')" class="report-export" aria-label="统计导出">
        <el-button
            :disabled="disabled || !input || operation.blocked.value || downloading"
            :loading="operation.busy.value"
            @click="generate"
            >生成 Excel 快照</el-button
        >
        <p class="muted">按已应用条件在服务器生成新快照；文件不含姓名、电话或证件号码。</p>
        <OutcomeNotice
            v-if="problem"
            :failure="problem"
            :can-reconcile="!!operation.pendingKey.value && !operation.busy.value"
            @reconcile="operation.reconcile"
        />
        <p v-if="operation.success.value" role="status" class="success-notice">{{ operation.success.value }}</p>
        <OutcomeNotice v-if="failure" :failure="failure" />
        <div v-if="result" class="report-export-ready" data-testid="report-export-ready">
            <p>导出快照：{{ reportTime(result.generatedAt) }}（北京时间）</p>
            <p>有效期至 {{ reportTime(result.expiresAt) }}；下载时重新核对岗位与归属。</p>
            <p>已生成的文件不会随筛选变化；要导出新条件，请重新生成快照。</p>
            <el-button :loading="downloading" :disabled="downloading" @click="download">下载已生成的 Excel</el-button>
            <p v-if="downloaded" role="status">文件已交给浏览器下载，请核对浏览器下载列表。</p>
        </div>
    </section>
</template>
