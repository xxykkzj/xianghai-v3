<script setup lang="ts">
import { onMounted, ref, useId } from 'vue';
import type { ApprovalSummary } from '@hms/contracts';
import PageHeader from '../components/ui/PageHeader.vue';
import EmptyState from '../components/ui/EmptyState.vue';
import DataTable from '../components/ui/DataTable.vue';
import type { DataTableColumn } from '../components/ui/data-table';
import StatusBadge from '../components/ui/StatusBadge.vue';
import type { StatusToken } from '../status/tokens';
import { useApprovalPages } from '../integrations/approval-pages';
import { approvalStates as inboxStates } from '../integrations/safety';
import { useSession } from '../stores/session';
import OutcomeNotice from '../components/OutcomeNotice.vue';
const session = useSession(), pages = useApprovalPages(), attention = ref(false), state = ref(''), stateId = useId();
const columns: DataTableColumn[] = [
  { key: 'reference', label: '审批单', minWidth: 180, mobile: true },
  { key: 'state', label: '处理状态', width: 160, mobile: true },
  { key: 'progress', label: '登记进度', minWidth: 160, mobile: true },
  { key: 'attention', label: '人工处理', width: 130, mobile: true },
  { key: 'issues', label: '问题', minWidth: 230 },
];
function token(row: ApprovalSummary): StatusToken {
  if (row.source.state === 'REVOKED' || row.processingState === 'REVOKED' || row.needsAttention) return 'verify';
  if (row.processingState === 'CREATED') return 'available';
  if (row.processingState === 'IGNORED') return 'closed';
  return 'held';
}
function progressCount(count: number | null | undefined) {
  return count === null || count === undefined ? '待核对' : `${count} 人`;
}
async function search() { await pages.search({ state: state.value, attention: attention.value }); }
onMounted(search);
</script>
<template>
  <section class="approval-page">
    <PageHeader title="住宿审批" description="核对审批后带入房卡登记，可分批办理。" help="撤销审批不会自动收卡，请核对仍在用的批次。"><template #actions><div class="form-actions">
      <RouterLink v-if="session.has('approval.mappings.manage')" to="/approval-settings">字段映射与补漏</RouterLink>
      <el-button :loading="pages.loading.value" @click="search">刷新审批</el-button>
    </div></template></PageHeader>
    <el-form inline class="approval-filters" @submit.prevent="search">
      <label :for="stateId" class="approval-state-field">处理状态<el-select :id="stateId" v-model="state" aria-label="处理状态" :empty-values="[null, undefined]" @change="search"><el-option value="" label="全部未忽略" /><el-option v-for="(label, key) in inboxStates" :key="key" :value="key" :label="label" /></el-select></label>
      <el-checkbox v-model="attention" @change="search">只看待处理</el-checkbox>
      <span v-if="pages.succeeded.value">共 {{ pages.value.value?.pendingCount }} 条待处理</span>
    </el-form>
    <OutcomeNotice v-if="pages.failure.value" :failure="pages.failure.value" />
    <DataTable data-testid="approvals-table" :columns="columns" :rows="pages.rows.value" :row-key="row => row.id" :row-attrs="row => ({ 'data-testid': `approval-${row.id}`, 'data-approval-id': row.id })" :loading="pages.loading.value" :has-more="!!pages.next.value" :actions-width="206" aria-label="住宿审批列表" load-more-label="加载更多审批" @load-more="pages.more">
      <template #cell="{ row, column }">
        <RouterLink v-if="column.key === 'reference'" :to="`/approvals/${row.id}`" class="cell-text" :title="row.instanceReference">{{ row.instanceReference }}</RouterLink>
        <template v-else-if="column.key === 'state'"><StatusBadge :state="token(row)" :label="inboxStates[row.processingState]" /><span v-if="row.source.state === 'REVOKED'" class="source-warning">来源审批已撤销</span></template>
        <span v-else-if="column.key === 'progress'" class="approval-progress">
          已办 {{ progressCount(row.progress?.registered) }} · 剩余 {{ progressCount(row.progress?.remaining) }}
        </span>
        <template v-else-if="column.key === 'attention'">
          <StatusBadge v-if="row.needsAttention" state="verify" :label="row.progress?.registered === null ? '人数待核对' : '待处理提醒'" />
          <StatusBadge v-else-if="row.closedAt" state="closed" label="登记完毕" />
          <span v-else>—</span>
        </template>
        <span v-else-if="column.key === 'issues'" class="cell-text">需核对 {{ row.issueCounts.blocking }} 项 · 提醒 {{ row.issueCounts.warning }} 项</span>
      </template>
      <template #actions="{ row }">
        <div class="approval-actions">
          <el-button v-if="session.has('reservations.manage')" type="primary" size="small"
            :disabled="!row.allowedActions.includes('REGISTER')" @click="$router.push({ path: '/', query: { approval: row.id } })">
            {{ row.progress?.remaining === 0 ? '再登记一批' : '带入登记' }}
          </el-button>
          <RouterLink :to="`/approvals/${row.id}`">查看</RouterLink><RouterLink v-if="row.reservation" :to="`/reservations/${row.reservation.id}`" :title="row.reservation.reference" :aria-label="`打开已有订单 ${row.reservation.reference}`">打开已有订单</RouterLink></div>
      </template>
      <template #expand="{ row }">
        <div class="approval-row-details">
          <p>审批单：{{ row.instanceReference }}</p>
          <p v-if="row.source.state === 'REVOKED'" class="danger-text">来源审批已撤销，请核对在用房卡。</p>
          <p>需核对 {{ row.issueCounts.blocking }} 项 · 提醒 {{ row.issueCounts.warning }} 项</p>
          <p v-if="row.reservation">已有订单编号：{{ row.reservation.reference }}</p>
        </div>
      </template>
      <template #empty><EmptyState v-if="pages.succeeded.value && !pages.loading.value" text="当前没有符合条件的审批。" /><p v-else-if="pages.loading.value" role="status">正在读取审批…</p></template>
    </DataTable>
  </section>
</template>
<style scoped>
.approval-filters { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); margin-bottom: var(--space-3); }
.approval-state-field { display: grid; gap: var(--space-1); width: 220px; max-width: 100%; }
.cell-text { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.source-warning { display: block; color: var(--state-verify-text); font-size: 12px; }
.approval-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.approval-progress { white-space: normal; }
.approval-row-details { overflow-wrap: anywhere; }
.approval-row-details p { margin: var(--space-1) 0; }
@media (min-width: 768px) {
  .approval-page :deep(.page-header) { margin-bottom: var(--space-2); }
  .approval-filters { margin-bottom: var(--space-1); }
  .approval-state-field { display: flex; align-items: center; gap: var(--space-2); width: auto; }
  .approval-state-field :deep(.el-select) { width: 220px; max-width: 100%; }
}
</style>
