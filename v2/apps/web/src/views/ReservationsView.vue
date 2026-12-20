<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import EmptyState from '../components/ui/EmptyState.vue';
import StatusBadge from '../components/ui/StatusBadge.vue';
import DataTable from '../components/ui/DataTable.vue';
import CopyReference from '../components/ui/CopyReference.vue';
import type { DataTableColumn } from '../components/ui/data-table';
import { shortReference } from '../reservations/short-reference';
import { canVisit } from '../route-access';
import { reservationStatusTokens } from '../status/tokens';
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ReservationsResponseSchema } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../api';
import { useSession } from '../stores/session';
import { sourceLabels, reservationStatus } from '../reservations/presentation';
import OutcomeNotice from '../components/OutcomeNotice.vue';
const router = useRouter(); const session = useSession();
const rows = ref<ReturnType<typeof ReservationsResponseSchema.parse>['reservations']>([]);
const nextCursor = ref<string | null>(null); const loading = ref(false);
const failure = shallowRef<RequestFailure | null>(null); const draftId = ref<string | null>(null);
const draftKey = `hms:reservation-draft:${session.session?.staff.id}`;
type ReservationRow = ReturnType<typeof ReservationsResponseSchema.parse>['reservations'][number];
const columns: DataTableColumn[] = [
  { key: 'reference', label: '订单短号', width: 136, mobile: true },
  { key: 'contact', label: '联系人或团队', minWidth: 142, mobile: true },
  { key: 'during', label: '日期', minWidth: 188, mobile: true },
  { key: 'members', label: '人数', minWidth: 120 },
  { key: 'unassigned', label: '待分房', width: 90 },
  { key: 'source', label: '来源', width: 86 },
  { key: 'status', label: '状态', minWidth: 158 },
];
const rowKey = (row: ReservationRow) => row.id;
const rowAttrs = (row: ReservationRow) => ({ 'data-testid': 'reservation-row', 'data-reservation-id': row.id });
const revoked = (row: ReservationRow) => Boolean(row.approval && (row.approval.sourceState === 'REVOKED' || row.approval.sourceState === 'REFUSED' || row.approval.revokedAt));
const open = (row: ReservationRow) => router.push(`/reservations/${row.id}`);
let sequence = 0; let controller: AbortController | null = null;
async function load(more = false) {
  if (!canVisit('/reservations', session.has)) return;
  const authEpoch = session.epoch;
  const current = ++sequence; controller?.abort(); controller = new AbortController(); loading.value = true; failure.value = null;
  try {
    const data = await request(`/api/reservations${more && nextCursor.value ? `?after=${encodeURIComponent(nextCursor.value)}` : ''}`, ReservationsResponseSchema, { signal: controller.signal });
    if (current !== sequence || authEpoch !== session.epoch || !session.has('reservations.read')) return;
    rows.value = more ? [...rows.value, ...data.reservations] : data.reservations; nextCursor.value = data.nextCursor;
  } catch (error: unknown) { if (current === sequence && authEpoch === session.epoch) { failure.value = toFailure(error); if ([401, 403].includes(failure.value.httpStatus ?? 0)) { rows.value = []; nextCursor.value = null; } } }
  finally { if (current === sequence) loading.value = false; }
}
async function createUnregistered() { if (session.has('reservations.manage')) await router.push(`/reservations/unregistered/drafts/${crypto.randomUUID()}`); }
async function createDraft(team = false) {
  if (!session.has('reservations.manage')) return;
  try { const id = crypto.randomUUID(); localStorage.setItem(draftKey, id); await router.push(`/reservations/drafts/${id}${team ? "?team=1" : ""}`); }
  catch { failure.value = toFailure(new Error('Cannot save draft pointer')); }
}
onMounted(async () => {
  try { const id = localStorage.getItem(draftKey); if (id && /^[0-9a-f-]{36}$/i.test(id)) draftId.value = id; } catch { /* Listing does not require browser storage. */ }
  await load();
});
watch([() => session.epoch, () => session.has('reservations.read')], () => {
  ++sequence; controller?.abort(); rows.value = []; nextCursor.value = null; draftId.value = null; failure.value = null; loading.value = false;
  if (session.has('reservations.read')) void load();
});
onBeforeUnmount(() => { ++sequence; controller?.abort(); });
</script>
<template>
  <section class="reservations-view">
    <PageHeader title="预订与分房" help="先保存来寺名单，再按实际需要安排房间。未分房的访客始终保留在订单中。"><template #actions><template v-if="session.has('reservations.manage')"><el-button type="primary" @click="createDraft(false)">新建预订</el-button><el-button type="primary" @click="createDraft(true)">新建团队</el-button><el-button @click="createUnregistered">无登记按房预订</el-button></template></template></PageHeader>

    <OutcomeNotice v-if="failure" :failure="failure" />
    <p v-if="draftId" class="verification-note"><RouterLink :to="`/reservations/drafts/${draftId}`">继续上次草稿与结果核对 →</RouterLink></p>
    <DataTable data-testid="reservations-table" :rows="rows" :columns="columns" :row-key="rowKey" :row-attrs="rowAttrs" :loading="loading" :has-more="Boolean(nextCursor)" aria-label="预订列表" load-more-label="加载更多订单" @row-click="open" @load-more="load(true)">
      <template #toolbar><el-button size="small" :loading="loading" @click="load(false)">刷新订单</el-button></template>
      <template #cell="{ row, column }">
        <RouterLink v-if="column.key === 'reference'" :to="`/reservations/${row.id}`" :title="row.reference">{{ shortReference(row.reference) }}</RouterLink>
        <span v-else-if="column.key === 'contact'" :title="row.team?.name || row.contact?.name || '未登记联系人'">{{ row.team?.name || row.contact?.name || '未登记联系人' }}</span>
        <span v-else-if="column.key === 'during'">{{ row.during.from }} 至 {{ row.during.to }}</span>
        <span v-else-if="column.key === 'members'" :title="row.mode === 'ROOM_BLOCK' ? `名单 ${row.memberCount} 人 · 实际人数未登记` : `名单 ${row.memberCount} 人`">名单 {{ row.memberCount }} 人<span v-if="row.mode === 'ROOM_BLOCK'"> · 实际人数未登记</span></span>
        <template v-else-if="column.key === 'unassigned'"><StatusBadge v-if="row.mode === 'PERSON' && row.unassignedCount > 0" state="cleaning" :label="`${row.unassignedCount} 人`" /><span v-else>{{ row.mode === 'PERSON' ? '0 人' : '按房安排' }}</span></template>
        <span v-else-if="column.key === 'source'">{{ sourceLabels[row.source] }}</span>
        <template v-else-if="column.key === 'status'"><StatusBadge :state="reservationStatusTokens[row.status]" :label="reservationStatus(row)" /><span v-if="revoked(row)" class="source-warning">来源审批已撤销或终止 · 请核对</span></template>
      </template>
      <template #actions="{ row }"><RouterLink :to="`/reservations/${row.id}`" class="text-link">查看订单 →</RouterLink></template>
      <template #expand="{ row }"><p class="identifier">完整订单号：{{ row.reference }}</p><CopyReference :reference="row.reference" /><p>{{ row.team?.name || row.contact?.name || '未登记联系人' }} · {{ row.during.from }} 至 {{ row.during.to }}</p><p v-if="row.source === 'TEAM'">类别：{{ row.team?.categoryNameSnapshot || '未登记' }}</p><p>{{ sourceLabels[row.source] }} · 名单 {{ row.memberCount }} 人<span v-if="row.mode === 'PERSON'"> · 待分房 {{ row.unassignedCount }} 人</span><span v-else> · {{ row.source === 'TEAM' ? '团队按房' : '按房预约' }}，实际人数未登记</span></p><p><StatusBadge :state="reservationStatusTokens[row.status]" :label="reservationStatus(row)" /></p><p v-if="revoked(row)" class="danger-text">来源审批已撤销或终止 · 请核对</p></template>
      <template #empty><EmptyState v-if="!loading && !failure" text="还没有预订。可以先建立名单，稍后安排房间。" /><span v-else>{{ loading ? '正在读取订单…' : '订单读取失败，请查看上方提示。' }}</span></template>
    </DataTable>
  </section>
</template>

<style scoped>
.source-warning { display: block; color: var(--state-verify-text); font-size: 12px; line-height: 18px; white-space: normal; overflow-wrap: anywhere; }
</style>
