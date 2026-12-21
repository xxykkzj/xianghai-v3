<script setup lang="ts">
import { useRoute, useRouter } from 'vue-router';
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import {
  ApprovalResponseSchema, IdSchema, AllocationConflictDetailsSchema, CardBatchListSchema, CardBatchQuerySchema, CardBatchResponseSchema, StayIssueSchema,
  type CardBatch, type CardBatchQuery,
} from '@hms/contracts';
import { useLatestRead } from '../../integrations/read';
import { cardBatchListRequest, writeCardBatch, type LedgerWrite } from '../../ledger/api';
import { purposeLabels, roomIssueText, roomLabel, roomOccupancyLabel } from '../../ledger/form';
import { batchBadges, headcountLabel, remainingCards, returnAction } from '../../ledger/status';
import { useProtectedOperation } from '../../reservations/operation';
import { useCardRiskConfirmation } from '../../stays/card-risk';
import { useSession } from '../../stores/session';
import { canReadStayHistory } from '../../history/query';
import { type RequestFailure } from '../../api';
import OutcomeNotice from '../OutcomeNotice.vue';
import ProtectedOperationNotice from '../ProtectedOperationNotice.vue';
import DataTable from '../ui/DataTable.vue';
import DetailDrawer from '../ui/DetailDrawer.vue';
import StatusBadge from '../ui/StatusBadge.vue';
import type { DataTableColumn } from '../ui/data-table';
import CardBatchForm from './CardBatchForm.vue';
import CardReturnForm from './CardReturnForm.vue';
import CardBatchDetail from './CardBatchDetail.vue';
import CardLedgerReceipt from './CardLedgerReceipt.vue';
import { CardLedgerRow } from './CardLedgerRow';
import CardRiskConfirmationPanel from '../stays/CardRiskConfirmationPanel.vue';

const emit = defineEmits<{ 'history-changed': []; 'search-history': [search: string | { roomId: string; label: string }] }>();
const route = useRoute(), router = useRouter();
const intake = useLatestRead(ApprovalResponseSchema);
const intakeError = ref('');
const columns: DataTableColumn[] = [
  { key: 'recipientName', label: '领卡人', mobile: true, minWidth: 90 },
  { key: 'teamName', label: '团队或部门', minWidth: 90 },
  { key: 'headcount', label: '人数', width: 68, mobile: true },
  { key: 'rooms', label: '房间', minWidth: 120, mobile: true },
  { key: 'purpose', label: '用途', minWidth: 90 },
  { key: 'expiresOn', label: '到期日', width: 104, mobile: true },
  { key: 'count', label: '未收 / 总卡数', width: 104, mobile: true },
  { key: 'status', label: '状态', minWidth: 90, mobile: true },
];
const states: Record<CardBatchQuery['status'], string> = {
  in_use: '在用（含逾期）', overdue: '逾期未收', returned: '已收齐', all: '全部',
};
const pageSize = 20;
const mobile = ref(false);
const filtersOpen = ref(false);
let mobileScreen: MediaQueryList | undefined;
function updateMobileScreen() {
  mobile.value = mobileScreen?.matches ?? false;
  filtersOpen.value = false;
}
const filters = reactive({ q: '', purpose: '' as CardBatch['purpose'] | '', expiresFrom: '', expiresTo: '' });
const query = shallowRef<CardBatchQuery>({ status: 'in_use', page: 1, pageSize });
const hasBatchLink = computed(() => route.query['batch'] !== undefined);
const batchId = computed(() => {
  const id = IdSchema.safeParse(route.query['batch']);
  return id.success ? id.data.toLowerCase() : null;
});
const ready = ref(false);
let openedBatch: string | null = null;
const filterError = ref('');
const reader = useLatestRead(CardBatchListSchema);
const rows = computed(() => reader.value.value?.items ?? []);
const emptyText = computed(() => reader.failure.value ? '暂时无法读取房卡批次。'
  : hasBatchLink.value ? '未找到此房卡批次。' : '当前条件下没有房卡批次。');
const lastPage = computed(() => Math.max(1, Math.ceil((reader.value.value?.total ?? 0) / pageSize)));
const session = useSession();
const denied = ref(false);
const canManage = computed(() => !denied.value && session.has('reservations.manage'));
const canSearchHistory = computed(() => !denied.value && canReadStayHistory(session.has));
const historyKeyword = computed(() => canSearchHistory.value && !hasBatchLink.value && reader.value.value?.total === 0
  ? query.value.q : undefined);
const mode = ref<'create' | 'team' | 'return' | 'detail' | null>(null);
const selected = shallowRef<CardBatch | null>(null);
const canRegisterOnly = ref(false);
const allowManualFallback = ref(false);
const roomClearanceRequired = ref(false);
const returnNeedsReselection = ref(false);
const formRevision = ref(0);
let occupationAttempt = false;
const drawerTitle = computed(() => mode.value === 'team' ? '登记团队房卡'
  : mode.value === 'create' ? '登记房卡'
  : mode.value === 'return' ? (selected.value && returnAction(selected.value)?.title) ?? '收回房卡'
  : mode.value === 'detail' ? '批次详情' : '房卡风险核对');
const closing = ref(false);
let historyRoomOnClose: { roomId: string; label: string } | undefined;
const drawerOpen = computed({
  get: () => !closing.value && (mode.value !== null || risk.pending.value !== null),
  set: (open: boolean) => { if (!open && (mode.value || risk.pending.value)) closeDrawer(); },
});
const checkoutNotice = ref('');
const receipt = shallowRef<ReturnType<typeof CardBatchResponseSchema.parse> | null>(null);
const operation = useProtectedOperation('card-ledger', async body => {
  const result = CardBatchResponseSchema.parse(body);
  const { batch, departedRooms, checkoutWarning } = result;
  receipt.value = result;
  emit('history-changed');
  if (checkoutWarning) {
    const affected = batch.rooms.filter(room => checkoutWarning.roomIds.includes(room.roomId)).map(roomLabel);
    checkoutNotice.value = affected.join('、') + ' · ' + checkoutWarning.message;
  }
  operation.success.value = departedRooms?.length ? `已退房 ${departedRooms.length} 间，已生成清扫任务。` : `已保存批次 · ${batch.recipientName}`;
  const keepDetail = mode.value === 'detail' && selected.value?.id === batch.id;
  // 关闭动画仍会渲染标题和表单，到 closed 再清空批次。
  if (mode.value && mode.value !== 'detail') closing.value = true;
  const page = await refresh();
  if (keepDetail && mode.value === 'detail') {
    selected.value = page?.items.find(row => row.id === batch.id) ?? null;
    ++formRevision.value;
  }
  if (!page) throw new Error('Card ledger refresh failed');
}, { recoverCard: true, recoverLedger: true });
const risk = useCardRiskConfirmation(operation, true);
const operationBlocked = computed(() => !canManage.value || operation.blocked.value || reader.loading.value);
const writeBlocked = computed(() => closing.value || operationBlocked.value || risk.pending.value !== null);
const roomIssues = computed(() => {
  const details = operation.failure.value?.details;
  const issues = details?.['issues'];
  if (!Array.isArray(issues) || AllocationConflictDetailsSchema.safeParse(details).success || StayIssueSchema.array().safeParse(issues).success) return [];
  return issues.flatMap(roomIssueText);
});

function resetRoomOptions() {
  canRegisterOnly.value = false;
  allowManualFallback.value = false;
  roomClearanceRequired.value = false;
}

function resetDrawer() {
  closing.value = false;
  historyRoomOnClose = undefined;
  risk.cancel();
  intake.value.value = null;
  mode.value = null;
  selected.value = null;
  resetRoomOptions();
  occupationAttempt = false;
}

function exitBatchLink() {
  const query = { ...route.query };
  delete query['batch'];
  delete query['room'];
  void router.replace({ query, hash: route.hash });
}

function closeDrawer() {
  if (hasBatchLink.value && mode.value === 'return') exitBatchLink();
  else if (route.query['approval']) void router.replace('/');
  resetDrawer();
}

function searchRoomHistory(room: { roomId: string; label: string }) {
  if (!canSearchHistory.value || closing.value) return;
  historyRoomOnClose = room;
  closing.value = true;
}

function finishDrawerClose() {
  if (!closing.value) return;
  const room = historyRoomOnClose;
  closeDrawer();
  if (room && canSearchHistory.value) emit('search-history', room);
}

function searchHistoryByKeyword() {
  const keyword = historyKeyword.value;
  if (keyword) emit('search-history', keyword);
}

function openDrawer(action: NonNullable<typeof mode.value>, batch?: CardBatch) {
  if (closing.value) return;
  if (intake.loading.value || operation.busy.value || risk.pending.value) return;
  if (action !== 'detail' && writeBlocked.value) return;
  checkoutNotice.value = '';
  receipt.value = null;
  operation.success.value = '';
  if (!operation.blocked.value) operation.failure.value = null;
  selected.value = batch ?? null;
  resetRoomOptions();
  returnNeedsReselection.value = false;
  occupationAttempt = false;
  mode.value = action;
  ++formRevision.value;
}

async function refresh() {
  reader.value.value = null;
  if (hasBatchLink.value) {
    if (batchId.value) return reader.load(cardBatchListRequest({ batchId: batchId.value, status: 'all', page: 1, pageSize }));
    reader.invalidate();
    return null;
  }
  const page = await reader.load(cardBatchListRequest(query.value));
  if (page && page.page > 1 && (page.page - 1) * page.pageSize >= page.total) {
    query.value = { ...query.value, page: Math.max(1, Math.ceil(page.total / page.pageSize)) };
    return reader.load(cardBatchListRequest(query.value));
  }
  return page;
}

function applyFilters(status = query.value.status) {
  const result = CardBatchQuerySchema.safeParse({
    q: filters.q, purpose: filters.purpose || undefined, expiresFrom: filters.expiresFrom || undefined,
    expiresTo: filters.expiresTo || undefined, status, page: 1, pageSize,
  });
  filterError.value = result.success ? '' : '请核对到期日期范围。';
  if (!result.success) return;
  query.value = result.data;
  void refresh();
}

function setPage(page: number) {
  query.value = { ...query.value, page };
  void refresh();
}

function changeStatus(event: Event) {
  const select = event.target as HTMLSelectElement;
  applyFilters(select.value as CardBatchQuery['status']);
  select.value = query.value.status;
}

async function save(write: LedgerWrite) {
  if (writeBlocked.value) return;
  checkoutNotice.value = '';
  receipt.value = null;
  canRegisterOnly.value = false;
  occupationAttempt = write.kind !== 'return' && 'registerOnly' in write.input
    && !write.input.registerOnly && write.input.rooms.length > 0;
  await writeCardBatch(operation, risk, write);
}

async function handleConflict(failure: RequestFailure | null) {
  if (failure?.kind !== 'rejected' || failure.httpStatus !== 409) return;
  if (mode.value === 'return' && selected.value) {
    if (failure.code === 'LEDGER_RETURN_STALE' || failure.code === 'LEDGER_ROOMS_STALE') {
      // 确认已读会清空失败回执，本次表单仍须人工重选。
      returnNeedsReselection.value = true;
    }
    const id = selected.value.id;
    const page = await refresh();
    if (mode.value !== 'return' || selected.value?.id !== id) return;
    selected.value = page?.items.find(row => row.id === id) ?? null;
    ++formRevision.value;
  } else if (occupationAttempt) {
    if (failure.code === 'CARD_MODE_UNAVAILABLE') allowManualFallback.value = true;
    canRegisterOnly.value = ['ALLOCATION_CONFLICT', 'ALLOCATION_CLOSED', 'ALLOCATION_GENDER', 'ALLOCATION_CAPACITY',
      'STAY_CLEANING_REQUIRED', 'CARD_VALIDITY_INVALID', 'ROOM_DEVICE_EXECUTION_BLOCKED'].includes(failure.code);
  } else if (mode.value === 'detail' && failure.code === 'CARD_RETURN_REQUIRED') {
    roomClearanceRequired.value = true;
  }
}

function clearOnRevocation(failure: RequestFailure | null) {
  if (failure?.httpStatus !== 401 && failure?.httpStatus !== 403) return;
  denied.value = true;
  reader.value.value = null;
  closeDrawer();
}

watch(reader.failure, clearOnRevocation, { flush: 'sync' });
watch(operation.failure, failure => {
  clearOnRevocation(failure);
  void handleConflict(failure);
}, { flush: 'sync' });
async function reload() {
  if (await refresh()) denied.value = false;
}
watch([() => route.query['batch'], () => route.query['room']], () => {
  if (route.path !== '/') return;
  if (openedBatch && mode.value === 'return') resetDrawer();
  openedBatch = null;
  void reload();
});
watch([ready, batchId, rows, writeBlocked, mode, intake.loading], () => {
  const id = batchId.value;
  if (!ready.value || !id || openedBatch === id || writeBlocked.value || mode.value || intake.loading.value) return;
  const batch = rows.value.find(row => row.id === id);
  if (!batch || !returnAction(batch)) return;
  openDrawer('return', batch);
  if (mode.value === 'return') openedBatch = id;
});
onMounted(async () => {
  mobileScreen = window.matchMedia('(max-width: 767px)');
  updateMobileScreen();
  mobileScreen.addEventListener('change', updateMobileScreen);
  await reload();
  await risk.noticeOperation.reconcileOnOpen();
  ready.value = true;
  if (hasBatchLink.value) return;
  const id = IdSchema.safeParse(route.query['approval']);
  if (!id.success || !canManage.value || !session.has('approvals.read')) return;
  const result = await intake.load('/api/approvals/' + id.data);
  if (!result || mode.value || route.query['approval'] !== id.data) {
    intake.value.value = null;
    return;
  }
  if (writeBlocked.value || !result.approval.allowedActions.includes('REGISTER')) {
    intakeError.value = '暂不能带入登记，请核对审批状态及待处理的台账操作。';
    intake.value.value = null;
    return;
  }
  openDrawer('create');
});
onBeforeUnmount(() => mobileScreen?.removeEventListener('change', updateMobileScreen));
</script>

<template>
  <section class="inventory-panel card-ledger" data-testid="card-ledger" aria-labelledby="card-ledger-heading">
    <div class="ledger-heading">
      <h2 id="card-ledger-heading">房卡汇总</h2>
      <div v-if="canManage && !hasBatchLink" class="ledger-actions">
        <el-button type="primary" :disabled="writeBlocked" @click="openDrawer('create')">登记房卡</el-button>
        <el-button :disabled="writeBlocked" @click="openDrawer('team')">登记团队</el-button>
      </div>
    </div>
    <p v-if="!drawerOpen && checkoutNotice" class="verification-note" role="alert"><strong>{{ checkoutNotice }}</strong></p>
    <ProtectedOperationNotice v-if="!drawerOpen" :operation="risk.noticeOperation" />
    <CardLedgerReceipt v-if="!drawerOpen && canManage && receipt" :receipt="receipt" />
    <OutcomeNotice v-if="reader.failure.value" :failure="reader.failure.value" />
    <OutcomeNotice v-if="intake.failure.value" :failure="intake.failure.value" />
    <p v-if="intakeError" role="alert">{{ intakeError }}</p>
    <div v-if="hasBatchLink" class="ledger-actions">
      <el-button @click="exitBatchLink">退出批次查看</el-button>
      <el-button :loading="reader.loading.value" @click="reload">刷新台账</el-button>
    </div>
    <form v-show="!hasBatchLink" class="ledger-filters" @submit.prevent="applyFilters()">
      <label class="ledger-search">
        <span v-if="!mobile">领卡人、团队或楼栋房号</span>
        <input v-model="filters.q" maxlength="200" :aria-label="mobile ? '领卡人、团队或楼栋房号' : undefined"
          :placeholder="mobile ? '领卡人、团队或楼栋房号' : '如 东楼、东楼/102'" :enterkeyhint="mobile ? 'search' : undefined" />
      </label>
      <el-button v-if="mobile" class="ledger-filter-toggle" native-type="button" :aria-expanded="filtersOpen"
        aria-controls="ledger-status-filter ledger-filter-actions ledger-advanced-filter"
        @click="filtersOpen = !filtersOpen">筛选</el-button>
      <label v-show="!mobile || filtersOpen" id="ledger-status-filter">状态<select :value="query.status" @change="changeStatus">
        <option v-for="(label, value) in states" :key="value" :value="value">{{ label }}</option>
      </select></label>
      <div v-show="!mobile || filtersOpen" id="ledger-filter-actions" class="ledger-actions">
        <el-button native-type="submit">{{ mobile ? '应用筛选' : '筛选' }}</el-button>
        <el-button :loading="reader.loading.value" @click="reload">刷新台账</el-button>
      </div>
      <details v-show="!mobile || filtersOpen" id="ledger-advanced-filter" class="ledger-advanced">
        <summary>更多筛选</summary>
        <div class="ledger-filters">
          <label>用途<select v-model="filters.purpose">
            <option value="">全部用途</option>
            <option v-for="(label, value) in purposeLabels" :key="value" :value="value">{{ label }}</option>
          </select></label>
          <label>到期日起<input v-model="filters.expiresFrom" type="date" /></label>
          <label>到期日止<input v-model="filters.expiresTo" type="date" /></label>
        </div>
      </details>
    </form>
    <p v-if="!hasBatchLink && filterError" class="verification-note" role="alert">{{ filterError }}</p>
    <el-button v-if="historyKeyword" link type="primary" @click="searchHistoryByKeyword">到入住历史搜索</el-button>
    <section v-if="mobile" aria-label="房卡批次" :aria-busy="reader.loading.value">
      <p v-if="reader.loading.value" role="status">正在读取…</p>
      <ul v-else-if="rows.length" class="ledger-rows" role="list">
        <CardLedgerRow v-for="batch in rows" :key="batch.id" :batch="batch" :can-manage="canManage"
          :write-blocked="writeBlocked" @detail="openDrawer('detail', batch)" @collect="openDrawer('return', batch)" />
      </ul>
      <p v-else>{{ emptyText }}</p>
    </section>
    <DataTable v-else :columns="columns" :rows="rows" :row-key="batch => batch.id"
      :row-attrs="batch => ({ 'data-testid': `ledger-batch-${batch.id}` })"
      :loading="reader.loading.value" aria-label="房卡批次" :actions-width="130">
      <template #empty>{{ emptyText }}</template>
      <template #cell="{ row: batch, column }">
        <template v-if="column.key === 'recipientName'">{{ batch.recipientName }}</template>
        <template v-else-if="column.key === 'teamName'">{{ batch.teamName || '—' }}</template>
        <template v-else-if="column.key === 'headcount'">{{ headcountLabel(batch.headcount) }}</template>
        <template v-else-if="column.key === 'rooms'">
          <template v-if="!batch.rooms.length">—</template>
          <div v-for="room in batch.rooms" :key="room.linkId" class="ledger-room" :class="{ muted: room.departed }">
            {{ roomLabel(room) }}<template v-if="roomOccupancyLabel(room)">（{{ roomOccupancyLabel(room) }}）</template>
          </div>
        </template>
        <div v-else-if="column.key === 'purpose'" class="ledger-purpose">{{ purposeLabels[batch.purpose] }}</div>
        <time v-else-if="column.key === 'expiresOn'" :datetime="batch.expiresOn">{{ batch.expiresOn }}</time>
        <template v-else-if="column.key === 'count'">{{ remainingCards(batch) }} / {{ batch.cardCount }}</template>
        <div v-else class="ledger-actions ledger-status">
          <StatusBadge v-for="badge in batchBadges(batch)" :key="badge.label" :state="badge.state" :label="badge.label" />
        </div>
      </template>
      <template #actions="{ row: batch }">
        <div class="ledger-actions">
          <el-button @click="openDrawer('detail', batch)">详情</el-button>
          <el-button v-if="canManage && returnAction(batch)" :type="remainingCards(batch) ? 'primary' : ''"
            :disabled="writeBlocked" @click="openDrawer('return', batch)">{{ returnAction(batch)?.label }}</el-button>
        </div>
      </template>
    </DataTable>
    <div v-if="reader.value.value && lastPage > 1" class="ledger-actions ledger-pagination">
      <el-button :disabled="query.page <= 1" @click="setPage(query.page - 1)">上一页</el-button>
      <span role="status">第 {{ query.page }} / {{ lastPage }} 页 · 共 {{ reader.value.value.total }} 批</span>
      <el-button :disabled="query.page >= lastPage" @click="setPage(query.page + 1)">下一页</el-button>
    </div>
    <DetailDrawer v-model="drawerOpen" :title="drawerTitle" @closed="finishDrawerClose">
      <div class="ledger-fields">
        <p v-if="drawerOpen && checkoutNotice" class="verification-note" role="alert"><strong>{{ checkoutNotice }}</strong></p>
        <ProtectedOperationNotice v-if="drawerOpen" :operation="risk.noticeOperation" />
        <CardLedgerReceipt v-if="drawerOpen && canManage && receipt" :receipt="receipt" />
        <CardRiskConfirmationPanel v-if="risk.pending.value" :key="risk.pending.value.snapshot" :risk="risk.pending.value"
          v-model:confirmed="risk.confirmed.value" :stale="risk.stale.value" :disabled="operationBlocked"
          :request-id="risk.requestId.value" :action-label="mode === 'detail' ? '加房' : '登记房卡'"
          @confirm="risk.confirm" @cancel="risk.cancel" />
        <ul v-if="roomIssues.length" class="verification-note"><li v-for="(issue, index) in roomIssues" :key="index">{{ issue }}</li></ul>
        <CardBatchForm :approval="intake.value.value?.approval ?? null" v-if="mode === 'create' || mode === 'team'" :key="formRevision" :team="mode === 'team'"
          :disabled="writeBlocked" :can-register-only="canRegisterOnly" :allow-manual-fallback="allowManualFallback" @edited="resetRoomOptions"
          @save="input => save({ kind: 'create', input })" />
        <CardReturnForm v-else-if="mode === 'return' && selected" :key="formRevision" :batch="selected"
          :require-reselection="returnNeedsReselection"
          :source-room="hasBatchLink ? route.query['room'] : undefined"
          :disabled="writeBlocked" @save="input => selected && save({ kind: 'return', batch: selected, input })" />
        <CardBatchDetail v-else-if="mode === 'detail' && selected" :key="formRevision" :batch="selected"
          :disabled="writeBlocked" :can-manage="canManage" :can-register-only="canRegisterOnly"
          :allow-manual-fallback="allowManualFallback" :room-clearance-required="roomClearanceRequired"
          :can-search-history="canSearchHistory" @search-history="searchRoomHistory"
          @edited="resetRoomOptions" @save="input => selected && save({ kind: 'rooms', id: selected.id, input })" />
        <p v-else-if="mode && !reader.loading.value">当前列表没有这批房卡，请返回台账刷新或切换筛选条件。</p>
      </div>
    </DetailDrawer>
  </section>
</template>

<style scoped>
.ledger-room, .ledger-purpose, .ledger-status { white-space: normal; word-break: normal; overflow-wrap: anywhere; }
@media (max-width: 767px) {
  .card-ledger { gap: var(--space-2); }
  .ledger-heading .el-button { min-height: 36px; padding-inline: 8px; }
  form.ledger-filters { display: grid; grid-template-columns: minmax(0, 1fr) auto; }
  form.ledger-filters > :not(.ledger-search, .ledger-filter-toggle) { grid-column: 1 / -1; }
  .ledger-filter-toggle { min-height: 42px; }
  .ledger-rows { margin: 0; padding: 0; list-style: none; }
  .ledger-rows :deep(.ledger-row) {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    padding: 3px 0;
    border-bottom: 1px solid var(--temple-line);
  }
  .ledger-rows :deep(.ledger-row-detail) {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    min-width: 0;
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    font-size: 14px;
    line-height: 20px;
    text-align: left;
    cursor: pointer;
  }
  /* Expand the native detail button's hit area without nesting the return button. */
  .ledger-rows :deep(.ledger-row-detail::after) { content: ''; position: absolute; inset: 0; }
  .ledger-rows :deep(.ledger-row-detail:focus-visible) { outline: none; }
  .ledger-rows :deep(.ledger-row-detail:focus-visible::after) { outline: 2px solid var(--temple-blue); outline-offset: -2px; }
  .ledger-rows :deep(.ledger-row-recipient),
  .ledger-rows :deep(.ledger-row-context) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ledger-rows :deep(.ledger-row-recipient), .ledger-rows :deep(.ledger-row-badges) {
    display: flex;
    align-items: center;
    gap: 3px;
    min-width: 0;
  }
  .ledger-rows :deep(.ledger-row-detail.has-room-status) {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    row-gap: 0;
  }
  .ledger-rows :deep(.has-room-status .ledger-row-context) {
    grid-column: 1 / -1;
    font-size: 12px;
    line-height: 16px;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .ledger-rows :deep(.ledger-row-recipient strong) { flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; }
  .ledger-rows :deep(.ledger-row-recipient strong:not(:last-child)) { flex-shrink: 0; max-width: 55%; }
  .ledger-rows :deep(.ledger-row-badges) { margin-left: auto; flex-shrink: 0; }
  .ledger-rows :deep(.ledger-row-badge) {
    padding: 0 3px;
    border-radius: var(--radius);
    font-size: 11px;
    line-height: 16px;
    white-space: nowrap;
  }
  .ledger-rows :deep(.ledger-row-summary) {
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 28px;
    color: var(--temple-muted);
    font-size: 12px;
    line-height: 16px;
  }
  .ledger-rows :deep(.ledger-row-summary time) { white-space: nowrap; }
  .ledger-rows :deep(.ledger-row-collect) {
    position: relative;
    z-index: 1;
    min-height: 28px;
    padding: 0 8px;
  }
}
</style>
