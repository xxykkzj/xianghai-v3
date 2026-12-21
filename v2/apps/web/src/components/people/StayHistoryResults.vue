<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import type { StayHistoryRecord } from '@hms/contracts';
import { historyCardState, historyName, historyPhone, historyRoom, historyStart, historyStatus, historyTime, stayHistoryKindLabel } from '../../history/results';
import { useSession } from '../../stores/session';
import CardBatchPreview from '../home/CardBatchPreview.vue';
import DataTable from '../ui/DataTable.vue';
import DetailDrawer from '../ui/DetailDrawer.vue';
import StatusBadge from '../ui/StatusBadge.vue';
import type { DataTableColumn } from '../ui/data-table';

const props = defineProps<{ rows: StayHistoryRecord[]; more: boolean; loading: boolean; compact?: boolean }>();
const emit = defineEmits<{ 'load-more': [] }>();
const session = useSession();
const selected = ref<string | null>(null);
const previewBatchId = ref<string | null>(null);
const detail = computed(() => props.rows.find(row => row.id === selected.value));
function closeDetail() {
  selected.value = null;
  previewBatchId.value = null;
}
watch(detail, row => { if (!row) closeDetail(); });
const mobile = ref(false);
let mobileViewport: MediaQueryList | undefined;
function updateMobile(event: MediaQueryListEvent) {
  mobile.value = event.matches;
}
onMounted(() => {
  mobileViewport = window.matchMedia('(max-width: 767px)');
  mobile.value = mobileViewport.matches;
  mobileViewport.addEventListener('change', updateMobile);
});
onUnmounted(() => mobileViewport?.removeEventListener('change', updateMobile));
const columns = [
  { key: 'kind', label: '类型', minWidth: 94, mobile: true },
  { key: 'name', label: '住客 / 领卡人', minWidth: 125, mobile: true },
  { key: 'room', label: '房间', minWidth: 105, mobile: true },
  { key: 'in', label: '入住 / 领卡时间', minWidth: 140, mobile: true },
  { key: 'out', label: '实际离店', minWidth: 140 },
  { key: 'status', label: '状态', minWidth: 100 },
] satisfies DataTableColumn[];
const compactColumns = columns.filter(column => ['kind', 'name', 'in'].includes(column.key))
  .map(column => ({ ...column, mobile: true }));
</script>

<template>
  <p v-if="rows.some(row => row.kind === 'card_only')" class="muted">仅领卡，实际住客未登记</p>
  <DataTable :rows="rows" :columns="compact ? compactColumns : columns" :actions-width="90" :row-key="row => row.id" :row-attrs="row => ({ 'data-history-id': row.id })"
    :has-more="more" :loading="loading" aria-label="入住历史结果" data-testid="stay-history-results" @load-more="emit('load-more')">
    <template #cell="{ row, column }">
      <template v-if="column.key === 'kind'">
        <span>{{ stayHistoryKindLabel[row.kind] }}</span>
        <span v-if="mobile" class="history-mobile-status"><StatusBadge :state="historyStatus(row.status)[0]" :label="historyStatus(row.status)[1]" /></span>
      </template>
      <template v-else-if="column.key === 'name'">
        <div class="history-name">
          {{ historyName(row) }}<template v-if="row.kind !== 'card_only' && row.person">
            <small v-if="historyPhone(row.person.maskedPhone)"> · {{ historyPhone(row.person.maskedPhone) }}</small>
            <div v-if="row.batch" class="muted">领卡人 {{ row.batch.recipientName }}</div>
          </template>
        </div>
      </template>
      <template v-else-if="column.key === 'room'">
        <div v-if="row.room" class="history-room">
          {{ row.room.building + ' ' }}<span class="history-room-number">{{ row.room.number }}</span>
        </div>
        <template v-else>{{ historyRoom(row.room) }}</template>
      </template>
      <template v-else-if="column.key === 'in'">
        <span><template v-if="mobile">{{ historyStart(row).label + ' ' }}</template>{{ historyTime(historyStart(row).at) }}</span>
        <div v-if="mobile && row.kind !== 'card_only' && row.actualCheckOutAt">离店 {{ historyTime(row.actualCheckOutAt) }}</div>
      </template>
      <template v-else-if="column.key === 'out'">{{ historyTime(row.actualCheckOutAt) }}</template>
      <StatusBadge v-else-if="!mobile" :state="historyStatus(row.status)[0]" :label="historyStatus(row.status)[1]" />
    </template>
    <template #actions="{ row }"><el-button @click="selected = row.id">查看详情</el-button></template>
  </DataTable>
  <DetailDrawer :model-value="Boolean(detail)" :title="previewBatchId ? '批次详情（只读）' : '入住历史详情'"
    @update:model-value="open => { if (!open) closeDetail(); }">
    <template v-if="previewBatchId">
      <el-button link type="primary" @click="previewBatchId = null">返回入住历史详情</el-button>
      <CardBatchPreview :batch-id="previewBatchId" />
    </template>
    <template v-else-if="detail">
      <p v-if="detail.kind === 'card_only'">仅领卡，实际住客未登记</p>
      <dl class="history-detail">
        <dt>房间</dt><dd>{{ historyRoom(detail.room) }}</dd>
        <dt>状态</dt><dd><StatusBadge :state="historyStatus(detail.status)[0]" :label="historyStatus(detail.status)[1]" /></dd>
        <dt>住客</dt><dd>{{ detail.kind === 'card_only' ? '未登记' : detail.person?.name ?? '未登记' }}</dd>
        <template v-if="detail.kind !== 'card_only' && detail.person">
          <dt>电话</dt><dd>{{ historyPhone(detail.person.maskedPhone) ?? '未登记' }}</dd>
          <dt>证件</dt><dd>{{ detail.person.maskedDocument ?? '未登记' }}</dd>
        </template>
        <template v-if="detail.batch">
          <dt>领卡人</dt><dd>{{ detail.batch.recipientName }}</dd>
        </template>
        <dt>实际到店</dt><dd>{{ historyTime(detail.actualCheckInAt) }}</dd>
        <dt>实际离店</dt><dd>{{ historyTime(detail.actualCheckOutAt) }}</dd>
        <template v-if="detail.stay">
          <dt>住宿段</dt><dd>{{ detail.stay.during.from }} 至 {{ detail.stay.during.to }}</dd>
        </template>
        <template v-if="detail.reservation">
          <dt>原订单</dt><dd><RouterLink :to="`/reservations/${detail.reservation.id}`">{{ detail.reservation.reference }}</RouterLink></dd>
        </template>
        <template v-if="detail.move">
          <dt>换房关系</dt>
          <dd>
            <span v-if="detail.move.previousStayId">从其他房间换入</span>
            <span v-if="detail.move.previousStayId && detail.move.nextStayIds.length"> · </span>
            <span v-if="detail.move.nextStayIds.length">已换至其他房间</span>
          </dd>
        </template>
        <template v-if="detail.batch">
          <dt>领卡时间</dt><dd>{{ historyTime(detail.batch.issuedAt) }}</dd>
          <dt>房卡批次</dt>
          <dd>
            {{ historyStatus(detail.batch.status)[1] }} · 已收 {{ detail.batch.returnedCount }} / {{ detail.batch.cardCount }} 张
            · {{ detail.batch.expiresOn }} 到期
            <span v-if="detail.batch.needsReview"> · 待核对</span>
            <span v-if="detail.batch.markedDisabledInLock"> · 已登记注销</span>
            <el-button v-if="session.has('reservations.read')" link type="primary" @click="previewBatchId = detail?.batch?.id ?? null">查看批次</el-button>
          </dd>
          <dt v-if="detail.batch.cardNumbers.length">批次卡号</dt><dd v-if="detail.batch.cardNumbers.length">{{ detail.batch.cardNumbers.join('、') }}</dd>
        </template>
        <template v-if="detail.cards.length">
          <dt>住宿段房卡</dt>
          <dd><div v-for="card in detail.cards" :key="card.id">{{ card.printedNumber ?? '卡号未登记' }} · {{ historyCardState[card.state] }}</div></dd>
        </template>
      </dl>
    </template>
  </DetailDrawer>
</template>

<style scoped>
.history-name, .history-room { white-space: normal; overflow-wrap: anywhere; }
.history-room-number { display: inline-block; max-width: 100%; }
.history-mobile-status { display: inline-block; margin-inline-start: 8px; }
.history-detail { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 16px; }
.history-detail dd { margin: 0; overflow-wrap: anywhere; }
</style>
