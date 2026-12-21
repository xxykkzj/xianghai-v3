<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { useRoute } from 'vue-router';
import {
    ApprovalResponseSchema,
    ApprovalCorrectionResponseSchema,
    ApprovalOperationReceiptSchema,
    SaveApprovalCorrectionSchema,
    type ApprovalCorrectionResponse,
    type DocumentAction,
    type DocumentTypeSchema,
} from '@hms/contracts';
import { RequestFailure, toFailure } from '../api';
import { useLatestRead } from '../integrations/read';
import { approvalStates } from '../integrations/safety';
import { useSession } from '../stores/session';
import { useProtectedOperation } from '../reservations/operation';
import OutcomeNotice from '../components/OutcomeNotice.vue';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
import ApprovalIssues from '../components/integrations/ApprovalIssues.vue';
import CardBatchPreview from '../components/home/CardBatchPreview.vue';
import DetailDrawer from '../components/ui/DetailDrawer.vue';
const id = String(useRoute().params['id']),
    session = useSession(),
    reader = useLatestRead(ApprovalResponseSchema);
const approval = computed(() => reader.value.value?.approval ?? null);
const previewBatchId = ref<string | null>(null);
const correction = shallowRef<ApprovalCorrectionResponse | null>(null),
    payload = ref<ApprovalCorrectionResponse['draft']['payload'] | null>(null),
    actions = ref<Record<string, DocumentAction>>({}),
    reason = ref(''),
    closureNote = ref(''),
    page = ref(1),
    loadingDraft = ref(false),
    removingRow = ref<string | null>(null);
const draftReader = useLatestRead(ApprovalCorrectionResponseSchema),
    draftPointer = `hms:approval-draft:${session.session?.staff.id}:${id}`;
const visible = computed(() => payload.value?.rows.slice((page.value - 1) * 25, page.value * 25) ?? []),
    pages = computed(() => Math.max(1, Math.ceil((payload.value?.rows.length ?? 0) / 25)));
const operation = useProtectedOperation(
    `approval:${id}`,
    async (body) => {
        const edited = ApprovalCorrectionResponseSchema.safeParse(body);
        if (edited.success) {
            apply(edited.data);
            if (edited.data.draft.version > 1) await load();
            operation.success.value = '修正草稿已保护保存。';
            return;
        }
        const result = ApprovalResponseSchema.parse(body);
        const wasClosed = !!approval.value?.closedAt;
        reader.invalidate();
        reader.value.value = result;
        if (result.approval.closedAt || wasClosed) {
            closureNote.value = '';
            operation.success.value = result.approval.closedAt ? '登记完毕，已移出待处理。' : '已撤销结单，可以继续登记。';
        } else {
            operation.success.value = result.approval.reservation
                ? '已有订单已关联，请打开订单继续安排。'
                : '操作已接收，请刷新核对处理进度。';
        }
        if (result.approval.reservation || result.approval.closedAt) {
            correction.value = null;
            payload.value = null;
            actions.value = {};
        }
    },
    { url: (key) => `/api/approvals/operations/${key}`, schema: ApprovalOperationReceiptSchema },
);
function apply(value: ApprovalCorrectionResponse) {
    draftReader.invalidate();
    if (value.draft.inboxId !== id) throw new Error('审批草稿不匹配');
    correction.value = value;
    payload.value = structuredClone(value.draft.payload);
    actions.value = Object.fromEntries(
        value.draft.payload.rows.map((row) => [row.rowId, { action: 'KEEP' } as DocumentAction]),
    );
    removingRow.value = null;
    try {
        localStorage.setItem(draftPointer, value.draft.id);
    } catch {
        operation.failure.value = new RequestFailure(
            'rejected',
            'RECOVERY_UNAVAILABLE',
            '草稿已保存，但浏览器无法保存草稿编号。请保留当前页面核对。',
        );
    }
}
async function load() {
    await reader.load(`/api/approvals/${id}`);
}
async function loadDraft(draftId: string) {
    loadingDraft.value = true;
    try {
        const data = await draftReader.load(`/api/approval-correction-drafts/${draftId}`);
        if (data && data.draft.inboxVersion === approval.value?.version) apply(data);
    } finally {
        loadingDraft.value = false;
    }
}
async function setClosure(closed: boolean) {
    if (!approval.value) return;
    const note = closureNote.value.trim();
    await operation.run(
        `/api/approvals/${id}/closure`,
        { expectedVersion: approval.value.version, closed, ...(closed && note ? { note } : {}) },
        ApprovalResponseSchema,
    );
}
async function begin() {
    if (!approval.value) return;
    const draftId = crypto.randomUUID();
    try {
        localStorage.setItem(draftPointer, draftId);
    } catch {
        operation.failure.value = new RequestFailure(
            'rejected',
            'RECOVERY_UNAVAILABLE',
            '无法保存草稿编号，尚未发送修正请求。',
        );
        return;
    }
    await operation.run(
        `/api/approvals/${id}/correction-drafts`,
        { draftId, expectedInboxVersion: approval.value.version },
        ApprovalCorrectionResponseSchema,
    );
}
function removeRow(rowId: string) {
    if (!payload.value || removingRow.value !== rowId || operation.blocked.value || loadingDraft.value) return;
    payload.value.rows = payload.value.rows.filter((row) => row.rowId !== rowId);
    delete actions.value[rowId];
    removingRow.value = null;
    page.value = Math.min(page.value, pages.value);
}
function body() {
    if (!payload.value || !correction.value) throw new Error('Missing draft');
    return SaveApprovalCorrectionSchema.parse({
        expectedInboxVersion: correction.value.draft.inboxVersion,
        expectedDraftVersion: correction.value.draft.version,
        payload: {
            ...payload.value,
            startDate: payload.value.startDate || null,
            lastNight: payload.value.lastNight || null,
            declaredDuration:
                typeof payload.value.declaredDuration === 'number' ? payload.value.declaredDuration : null,
            rows: payload.value.rows.map((row) => ({
                rowId: row.rowId,
                name: row.name,
                gender: row.gender,
                phone: row.phone || null,
                document: actions.value[row.rowId] ?? { action: 'KEEP' },
            })),
        },
    });
}
async function save() {
    if (!correction.value) return;
    try {
        await operation.run(
            `/api/approval-correction-drafts/${correction.value.draft.id}`,
            body(),
            ApprovalCorrectionResponseSchema,
            'PUT',
        );
    } catch {
        operation.failure.value = new RequestFailure(
            'rejected',
            'VALIDATION_ERROR',
            '请核对修正字段。证件可不填，填写时须使用证件专用栏。',
        );
    }
}
async function retryDraft() {
    if (!correction.value) return;
    try {
        await operation.retryDraft(
            `/api/approval-correction-drafts/${correction.value.draft.id}`,
            body(),
            ApprovalCorrectionResponseSchema,
        );
    } catch {
        operation.failure.value = new RequestFailure('rejected', 'VALIDATION_ERROR', '请重新填写并核对原修正内容。');
    }
}
async function retry(phase: 'FETCH' | 'PARSE') {
    if (approval.value)
        await operation.run(
            `/api/approvals/${id}/retry`,
            { expectedVersion: approval.value.version, phase },
            ApprovalResponseSchema,
        );
}
async function ignore() {
    if (approval.value && reason.value.trim())
        await operation.run(
            `/api/approvals/${id}/ignore`,
            { expectedVersion: approval.value.version, reason: reason.value },
            ApprovalResponseSchema,
        );
}
function action(rowId: string, value: string) {
    actions.value[rowId] =
        value === 'SET'
            ? { action: 'SET', type: 'CN_ID', number: '' }
            : value === 'CLEAR'
              ? { action: 'CLEAR' }
              : { action: 'KEEP' };
}
function documentNumber(rowId: string, value: string) {
    const current = actions.value[rowId];
    if (current?.action === 'SET') {
        current.number = value;
    }
}
function documentType(rowId: string, value: string) {
    const current = actions.value[rowId];
    if (current?.action === 'SET' && ['CN_ID', 'PASSPORT', 'HK_MACAO_PERMIT', 'TAIWAN_PERMIT'].includes(value)) {
        current.type = value as ReturnType<typeof DocumentTypeSchema.parse>;
    }
}
onMounted(async () => {
    await load();
    if (approval.value?.reservation || approval.value?.closedAt) return;
    try {
        const saved = localStorage.getItem(draftPointer);
        if (saved && /^[\da-f-]{36}$/i.test(saved)) await loadDraft(saved);
    } catch (error: unknown) {
        operation.failure.value = toFailure(error);
    }
});
onBeforeUnmount(() => {
    payload.value = null;
    actions.value = {};
    correction.value = null;
});
</script>
<template>
    <section>
        <PageHeader title="审批详情"><template #actions><div class="form-actions">
                <RouterLink to="/approvals">审批列表</RouterLink
                ><el-button :loading="reader.loading.value" @click="load">刷新审批状态</el-button>
            </div></template></PageHeader>
        <ProtectedOperationNotice :operation="operation" /><OutcomeNotice
            v-if="reader.failure.value"
            :failure="reader.failure.value"
        /><OutcomeNotice v-if="draftReader.failure.value" :failure="draftReader.failure.value" /><template
            v-if="approval"
            ><section class="inventory-panel">
                <h2 class="approval-reference">{{ approval.instanceReference }}</h2>
                <p>
                    {{ approvalStates[approval.processingState] }}<span v-if="approval.needsAttention">
                        · {{ approval.progress?.registered === null ? '人数待核对' : '待处理' }}</span
                    > · 来源
                    {{
                        approval.source.state === 'REVOKED'
                            ? '已撤销'
                            : approval.source.state === 'AGREED'
                              ? '已同意'
                              : '待核对'
                    }}
                </p>
                <p v-if="approval.parsed">
                    {{ approval.parsed.during.from }} 到店 · {{ approval.parsed.during.to }} 离店 ·
                    {{ approval.parsed.computedNights }} 晚<span v-if="approval.parsed.referrer">
                        · 领卡人来源 {{ approval.parsed.referrer }}</span
                    >
                </p>
                <RouterLink
                    v-if="approval.reservation"
                    class="text-link"
                    :to="`/reservations/${approval.reservation.id}`"
                    >打开已有订单 {{ approval.reservation.reference }}</RouterLink
                >
                <p v-if="approval.progress">已登记 {{ approval.progress.registered ?? '未登记' }} 人 / 共 {{ approval.progress.total ?? '未登记' }} 人，剩余 {{ approval.progress.remaining ?? '未登记' }} 人</p>
                <el-button v-if="session.has('reservations.manage')" :disabled="!approval.allowedActions.includes('REGISTER') || reader.loading.value || operation.blocked.value" type="primary"
                    @click="$router.push({ path: '/', query: { approval: approval.id } })">
                    {{ approval.progress?.remaining === 0 ? '再登记一批' : '带入登记' }}
                </el-button>
                <p v-if="approval.closedAt">已登记完毕，其余人员不再登记。</p>
                <div v-if="session.has('approvals.manage')" class="form-actions">
                    <template v-if="approval.allowedActions.includes('CLOSE')">
                        <label>结单备注（选填）<input v-model="closureNote" maxlength="500" placeholder="如其余人员不来了" /></label>
                        <el-button :disabled="reader.loading.value || operation.blocked.value || loadingDraft" @click="setClosure(true)">登记完毕</el-button>
                    </template>
                    <el-button v-if="approval.allowedActions.includes('REOPEN')" :disabled="reader.loading.value || operation.blocked.value" @click="setClosure(false)">撤销结单</el-button>
                </div>
                <p v-if="approval.source.state === 'REVOKED' && approval.batches?.length" class="verification-note">请核对已登记批次，系统未自动收卡。</p>
                <h3>已关联批次</h3>
                <ul v-if="approval.batches?.length">
                    <li v-for="batch in approval.batches" :key="batch.id">
                        {{ batch.recipientName }} · {{ batch.headcount ?? '未登记' }} 人 · 已收 {{ batch.returnedCount }} / {{ batch.cardCount }} 张 · {{ batch.expiresOn }} 到期
                        <el-button v-if="session.has('reservations.read')" link type="primary" @click="previewBatchId = batch.id">查看批次</el-button>
                    </li>
                </ul>
                <p v-else>暂无登记</p>
                <a
                    v-if="approval.parsed?.approvalLink"
                    :href="approval.parsed.approvalLink"
                    target="_blank"
                    rel="noreferrer noopener"
                    >在钉钉查看来源审批</a
                ><ApprovalIssues :issues="approval.issues" />
            </section>
            <section v-if="session.has('approvals.manage') && !approval.closedAt && (approval.allowedActions.includes('CORRECT') || correction)" class="inventory-panel">
                <h2>安全修正</h2>
                <p>保存修正后按新名单统计总人数。带入登记仍使用来源审批，表单中可直接修改。</p>
                <p>
                    证件可选。开始日期与“最后住宿的一晚”决定离店日期；审批时长仅用于核对。性别缺失须逐行补全，不会从姓名推测。
                </p>
                <el-button
                    v-if="approval.allowedActions.includes('CORRECT')"
                    :disabled="operation.blocked.value || loadingDraft"
                    @click="begin"
                    >{{ correction ? '重新建立修正草稿' : '建立修正草稿' }}</el-button
                ><template v-if="payload && correction"
                    ><p>
                        草稿版本 {{ correction.draft.version }} · 来源快照版本
                        {{ correction.draft.inboxVersion }}。刷新审批不会覆盖此快照。
                    </p>
                    <fieldset
                        :disabled="operation.blocked.value || loadingDraft"
                    >
                        <div class="reservation-fields">
                            <label>住宿开始日期<input v-model="payload.startDate" type="date" /></label
                            ><label>最后住宿的一晚<input v-model="payload.lastNight" type="date" /></label
                            ><label
                                >审批住宿时长<input
                                    v-model.number="payload.declaredDuration"
                                    type="number"
                                    min="0" /></label
                            ><label>领卡人来源<input v-model="payload.referrer" maxlength="100" /></label>
                        </div>
                        <p>审批名单 {{ payload.rows.length }} 人 · 第 {{ page }} / {{ pages }} 页</p>
                        <article
                            v-for="row in visible"
                            :key="row.rowId"
                            class="inventory-panel"
                            :data-testid="`approval-row-${row.originalRowNumber}`"
                        >
                            <h3>原第 {{ row.originalRowNumber }} 行</h3>
                            <div class="reservation-fields">
                                <label
                                    >第 {{ row.originalRowNumber }} 行姓名<input
                                        v-model="row.name"
                                        maxlength="100"
                                        autocomplete="off" /></label
                                ><label
                                    >第 {{ row.originalRowNumber }} 行性别<select
                                        :aria-label="`第 ${row.originalRowNumber} 行性别`"
                                        v-model="row.gender"
                                    >
                                        <option :value="null">待补全</option>
                                        <option value="MALE">男众</option>
                                        <option value="FEMALE">女众</option>
                                    </select></label
                                ><label
                                    >第 {{ row.originalRowNumber }} 行电话<input
                                        v-model="row.phone"
                                        maxlength="40"
                                        autocomplete="off" /></label
                                ><label
                                    >第 {{ row.originalRowNumber }} 行证件处理<select
                                        :aria-label="`第 ${row.originalRowNumber} 行证件处理`"
                                        :value="actions[row.rowId]?.action"
                                        @change="action(row.rowId, ($event.target as HTMLSelectElement).value)"
                                    >
                                        <option value="KEEP">
                                            {{ row.document.protected ? '保留已保护证件' : '保持未登记' }}
                                        </option>
                                        <option value="SET">登记或替换证件</option>
                                        <option value="CLEAR">清空本单证件</option>
                                    </select></label
                                ><template v-if="actions[row.rowId]?.action === 'SET'"
                                    ><label
                                        >第 {{ row.originalRowNumber }} 行证件类型<select
                                            :aria-label="`第 ${row.originalRowNumber} 行证件类型`"
                                            :value="
                                                (actions[row.rowId] as Extract<DocumentAction, { action: 'SET' }>).type
                                            "
                                            @change="
                                                documentType(row.rowId, ($event.target as HTMLSelectElement).value)
                                            "
                                        >
                                            <option value="CN_ID">身份证</option>
                                            <option value="PASSPORT">护照</option>
                                            <option value="HK_MACAO_PERMIT">港澳证件</option>
                                            <option value="TAIWAN_PERMIT">台湾证件</option>
                                        </select></label
                                    ><label
                                        >第 {{ row.originalRowNumber }} 行证件号码<input
                                            :value="
                                                (actions[row.rowId] as Extract<DocumentAction, { action: 'SET' }>)
                                                    .number
                                            "
                                            maxlength="64"
                                            autocomplete="off"
                                            @input="
                                                documentNumber(row.rowId, ($event.target as HTMLInputElement).value)
                                            " /></label
                                ></template>
                            </div>
                            <p v-if="row.document.protected">已保护：{{ row.document.masked }}</p>
                            <template v-if="removingRow === row.rowId">
                                <p role="alert">
                                    确认从本次修正名单移除原第
                                    {{ row.originalRowNumber }} 行？来源审批仍保留，其他行号不变；保存后才生效。
                                </p>
                                <el-button type="danger" @click="removeRow(row.rowId)"
                                    >确认移除原第 {{ row.originalRowNumber }} 行</el-button
                                >
                                <el-button @click="removingRow = null">保留这一行</el-button>
                            </template>
                            <el-button v-else @click="removingRow = row.rowId"
                                >移除原第 {{ row.originalRowNumber }} 行</el-button
                            >
                        </article>
                    </fieldset>
                    <div v-if="pages > 1" class="form-actions">
                        <el-button :disabled="page === 1" @click="page--">上一页审批名单</el-button
                        ><el-button :disabled="page === pages" @click="page++">下一页审批名单</el-button>
                    </div>
                    <ApprovalIssues :issues="correction.issues" />
                    <div class="form-actions">
                        <el-button :disabled="operation.blocked.value || loadingDraft" @click="save"
                            >保存审批修正</el-button
                        ><el-button :disabled="operation.busy.value" @click="loadDraft(correction.draft.id)"
                            >读取已保护草稿</el-button
                        ><el-button v-if="operation.canReenterDraft.value" @click="retryDraft"
                            >以原编号核对重新输入的修正</el-button
                        >
                    </div></template
                >
            </section>
            <section v-if="session.has('approvals.manage')" class="inventory-panel">
                <h2>处理与核对</h2>
                <div class="form-actions">
                    <el-button
                        v-if="approval.allowedActions.includes('RETRY_FETCH')"
                        :disabled="operation.blocked.value"
                        @click="retry('FETCH')"
                        >重试拉取详情</el-button
                    ><el-button
                        v-if="approval.allowedActions.includes('RETRY_PARSE')"
                        :disabled="operation.blocked.value"
                        @click="retry('PARSE')"
                        >重新解析审批</el-button
                    >
                </div>
                <template v-if="approval.allowedActions.includes('IGNORE')"
                    ><label>忽略原因<input v-model="reason" maxlength="500" /></label
                    ><el-button :disabled="operation.blocked.value || !reason.trim()" @click="ignore"
                        >保留记录并忽略</el-button
                    ></template
                >
                <details>
                    <summary>安全处理记录</summary>
                    <ul>
                        <li v-for="attempt in approval.attempts" :key="attempt.id">
                            {{ attempt.occurredAt }} · {{ attempt.phase }} · {{ attempt.outcome
                            }}<span v-if="attempt.safeCode"> · {{ attempt.safeCode }}</span>
                        </li>
                    </ul>
                </details>
            </section></template
        >
        <DetailDrawer :model-value="Boolean(previewBatchId && session.has('reservations.read'))" title="批次详情（只读）"
            @update:model-value="open => { if (!open) previewBatchId = null; }">
            <CardBatchPreview v-if="previewBatchId" :batch-id="previewBatchId" />
        </DetailDrawer>
    </section>
</template>

<style scoped>
.approval-reference { overflow-wrap: anywhere; }
</style>
