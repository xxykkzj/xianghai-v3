<script setup lang="ts">
import { roomLabel } from '../ledger/form';
import PageHeader from '../components/ui/PageHeader.vue';
import DataTable from '../components/ui/DataTable.vue';
import StatusBadge from '../components/ui/StatusBadge.vue';
import type { DataTableColumn } from '../components/ui/data-table';
import type { StatusToken } from '../status/tokens';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import { KeyCardsResponseSchema, RecordCardReturnSchema, RecordCardVoidSchema, RecordCardLostSchema, RecordCardPrintedNumberSchema, StayOperationResponseSchema, type KeyCard } from '@hms/contracts';
import { request, RequestFailure, toFailure } from '../api';
import { useProtectedOperation } from '../reservations/operation';
import { useSession } from '../stores/session';
import { displayInstant, instantToShanghaiInput, shanghaiInputToInstant } from '../stays/time';
import { canSupplementPrintedNumber, cardIdentityLabel, cardMatchesSearch } from '../stays/card-identity';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
import OutcomeNotice from '../components/OutcomeNotice.vue';
import OccurrenceFields from '../components/stays/OccurrenceFields.vue';
import CardIdentity from '../components/stays/CardIdentity.vue';
type Action = 'RETURN' | 'VOID' | 'LOST' | 'PRINTED_NUMBER';
const session = useSession();
const epoch = session.epoch;
const columns: DataTableColumn[] = [
  { key: 'room', label: '楼栋/房号', mobile: true, minWidth: 140 },
  { key: 'state', label: '卡状态', mobile: true, width: 110 },
  { key: 'identity', label: '原卡识别号', mobile: true, minWidth: 170 },
  { key: 'time', label: '发卡时间（北京时间）', width: 150 },
];
const states: Record<KeyCard['state'], StatusToken> = { ISSUED: 'held', RETURNED: 'available', REVOKED: 'closed', LOST: 'verify' };
const route = useRoute(); const cards = shallowRef<KeyCard[]>([]); const loading = ref(false); const failure = shallowRef<RequestFailure | null>(null);
const pendingOnly = ref(!route.query['stay']); const search = ref(''); const selected = shallowRef<{ card: KeyCard; action: Action } | null>(null);
const fromLedger = computed(() => route.query['ledger'] === '1' && typeof route.query['stay'] === 'string');
const confirmed = ref(false); const reason = ref(''); const printedCardNumber = ref(''); const backfill = ref(false); const occurredAt = ref(''); const backfillReason = ref('');
const labels = { ISSUED: '已发', RETURNED: '已收回', REVOKED: '已注销', LOST: '遗失' };
const actionLabels = { RETURN: '登记已收卡', VOID: '登记已注销', LOST: '登记遗失', PRINTED_NUMBER: '补填卡面号' };
let sequence = 0; let alive = true; let controller: AbortController | null = null;
const freshRead = ref(false);
const operation = useProtectedOperation('key-cards', async (body) => { StayOperationResponseSchema.parse(body); selected.value = null; await load(); operation.success.value = '房卡记录已确认，原房间和住宿段记录已保留。'; }, { recoverCard: true });
const canWrite = computed(() => alive && session.epoch === epoch && session.has('reservations.manage') && freshRead.value && !loading.value && !operation.blocked.value);
const canSubmit = computed(() => canWrite.value && selected.value !== null && cards.value.some(card => card.id === selected.value?.card.id && card.version === selected.value.card.version));
const visible = computed(() => cards.value.filter((card) => (!route.query['stay'] || card.stayId === route.query['stay']) && (!pendingOnly.value || (card.returnRequiredAt !== null && ['ISSUED', 'LOST'].includes(card.state))) && cardMatchesSearch(card, search.value)));
async function load() {
  if (!alive || session.epoch !== epoch) return;
  const current = ++sequence; controller?.abort(); controller = new AbortController(); loading.value = true; failure.value = null; freshRead.value = false;
  try {
    const query = new URLSearchParams(); const stay = route.query['stay'];
    if (typeof stay === 'string') query.set('stayId', stay);
    if (pendingOnly.value) query.set('pendingReturn', 'true');
    const result = await request(`/api/key-cards?${query.toString()}`, KeyCardsResponseSchema, { signal: controller.signal });
    if (alive && session.epoch === epoch && current === sequence) { cards.value = result.cards; freshRead.value = true; }
  } catch (error: unknown) {
    if (alive && session.epoch === epoch && current === sequence) {
      failure.value = toFailure(error);
      if ([401, 403].includes(failure.value.httpStatus ?? 0)) { cards.value = []; selected.value = null; await session.refresh(); }
    }
  }
  finally { if (alive && session.epoch === epoch && current === sequence) loading.value = false; }
}
function open(card: KeyCard, action: Action) {
  if (!canWrite.value) return;
  selected.value = { card, action }; confirmed.value = false; reason.value = ''; printedCardNumber.value = ''; backfill.value = false; occurredAt.value = ''; backfillReason.value = '';
}
async function submit() {
  if (!selected.value || !canSubmit.value) return;
  failure.value = null;
  try {
    const { card, action } = selected.value;
    const summary = { action, roomNumber: roomLabel(card) };
    if (action === 'PRINTED_NUMBER') {
      const body = RecordCardPrintedNumberSchema.parse({ expectedVersion: card.version, printedCardNumber: printedCardNumber.value, reason: reason.value });
      await operation.run(`/api/key-cards/${card.id}/printed-number`, body, StayOperationResponseSchema, 'POST', summary);
      return;
    }
    const occurrence = backfill.value ? { kind: 'BACKFILL', occurredAt: shanghaiInputToInstant(occurredAt.value), reason: backfillReason.value } : { kind: 'NOW' };
    const base = { expectedVersion: card.version, occurrence };
    const body = action === 'RETURN' ? RecordCardReturnSchema.parse({ ...base, confirmedReturned: confirmed.value }) : action === 'VOID' ? RecordCardVoidSchema.parse({ ...base, confirmedVoided: confirmed.value, reason: reason.value }) : RecordCardLostSchema.parse({ ...base, reason: reason.value });
    const replay = action === 'RETURN' && !backfill.value ? { cardId: card.id, expectedVersion: card.version } : undefined;
    await operation.run(`/api/key-cards/${card.id}/${action === 'RETURN' ? 'record-return' : action === 'VOID' ? 'record-void' : 'record-lost'}`, body, StayOperationResponseSchema, 'POST', replay ? { ...summary, replay } : summary);
  } catch (error: unknown) {
    failure.value = error instanceof RequestFailure ? error : new RequestFailure('rejected', 'VALIDATION_ERROR', selected.value?.action === 'PRINTED_NUMBER' ? '请核对卡面印刷号码（1–6 位数字或 NO.000031）及补填原因，尚未提交。' : '请核对线下处理确认、原因和北京时间，尚未提交房卡登记。');
  }
}
watch(() => route.query['stay'], stay => {
  cards.value = [];
  selected.value = null;
  if (pendingOnly.value === !stay) void load();
  else pendingOnly.value = !stay;
});
watch(pendingOnly, load);
onMounted(async () => {
  await operation.reconcileOnOpen();
  if (!freshRead.value) await load();
});
onBeforeUnmount(() => { alive = false; ++sequence; controller?.abort(); });
</script>
<template>
  <section>
    <PageHeader title="房卡清单" description="逐张核对原卡并登记线下处理，避免批量注销。" help="退房后的原卡仍保留在这里，逐张核对并记录线下处理；不按房号批量注销其他住宿段的卡。卡面印刷号码与设备返回的芯片序列号分开记录，不能互相替代。旧记录号的类型未确认，不推断为其中任何一种。"><template #actions><el-button :loading="loading" @click="load">刷新房卡清单</el-button></template></PageHeader>
    <ProtectedOperationNotice :operation="operation" /><OutcomeNotice v-if="failure" :failure="failure" />
    <p v-if="fromLedger" class="muted">当前范围为批次关联住宿段中已有的单卡。<RouterLink to="/">返回房卡汇总</RouterLink></p>
    <el-form :inline="true" class="key-card-filters"><el-form-item><label class="checkbox-label"><input v-model="pendingOnly" type="checkbox" />只看待收回</label></el-form-item><el-form-item><label>房间或卡号<input v-model="search" /></label></el-form-item><el-form-item v-if="route.query['stay']"><RouterLink to="/key-cards">查看全部房卡</RouterLink></el-form-item></el-form>
    <section v-if="selected" class="stay-action-panel card-actions">
      <div class="roster-heading"><h2>{{ actionLabels[selected.action] }} · {{ cardIdentityLabel(selected.card) }}</h2><el-button :disabled="operation.blocked.value" @click="selected = null">关闭房卡办理</el-button></div>
      <p>原房间 {{ roomLabel(selected.card) }}，仅处理这一张卡。</p>
      <p v-if="!freshRead" class="verification-note">最新房卡清单尚未读取成功，请刷新核对后再登记。原请求核对入口仍保留。</p>
      <p v-else-if="!cards.some(card => card.id === selected?.card.id && card.version === selected.card.version)" class="verification-note">这张卡的记录已更新，请从清单重新选择并核对。</p>
      <template v-if="selected.action === 'PRINTED_NUMBER'">
        <CardIdentity :card="selected.card" />
        <p class="verification-note">请核对实物卡面后首次补填；已有卡面号不能改写。此次仅补充登记，不执行制卡，也不改变芯片序列号。</p>
        <label>卡面印刷号码<input v-model="printedCardNumber" maxlength="9" autocomplete="off" placeholder="31 或 NO.000031" :disabled="operation.blocked.value" /></label>
        <label>补填原因<input v-model="reason" maxlength="500" :disabled="operation.blocked.value" /></label>
        <el-button type="primary" :disabled="!canSubmit || !printedCardNumber.trim() || !reason.trim()" @click="submit">确认补填卡面号</el-button>
      </template>
      <template v-else>
        <label v-if="selected.action !== 'LOST'" class="checkbox-label"><input v-model="confirmed" type="checkbox" :disabled="operation.blocked.value" />{{ selected.action === 'RETURN' ? '已实际收回并完成线下房卡处理' : '已在必达软件实际注销此卡' }}</label>
        <label v-if="selected.action !== 'RETURN'">房卡处理原因<input v-model="reason" maxlength="500" :disabled="operation.blocked.value" /></label>
        <p v-if="selected.action === 'LOST'" class="verification-note">遗失仍是未处理卡，不等于已收回或已注销。</p>
        <OccurrenceFields v-model:backfill="backfill" v-model:occurred-at="occurredAt" v-model:reason="backfillReason" :disabled="operation.blocked.value" />
        <el-button type="primary" :disabled="!canSubmit || (selected.action !== 'LOST' && !confirmed) || (selected.action !== 'RETURN' && !reason.trim())" @click="submit">确认房卡登记</el-button>
      </template>
    </section>
    <div data-testid="key-card-list" class="key-card-list">
      <DataTable :columns="columns" :rows="visible" :row-key="card => card.id" :row-attrs="card => ({ 'data-testid': `key-card-${card.id}` })" :actions-width="470" :loading="loading" aria-label="房卡清单" empty-text="此条件下没有房卡记录。">
        <template #empty>{{ loading ? '正在读取房卡…' : !freshRead ? '房卡清单暂时无法读取，请刷新核对。' : '此条件下没有房卡记录。' }}</template>
        <template #cell="{ row: card, column }">
          <span v-if="column.key === 'room'">{{ roomLabel(card) }}</span>
          <template v-else-if="column.key === 'state'"><StatusBadge :state="states[card.state]" :label="labels[card.state]" /><span v-if="card.returnRequiredAt && ['ISSUED', 'LOST'].includes(card.state)" class="pending-card">待收回</span></template>
          <h3 v-else-if="column.key === 'identity'" class="card-title">{{ cardIdentityLabel(card) }}</h3>
          <time v-else-if="column.key === 'time'" :datetime="card.issuedAt">{{ instantToShanghaiInput(card.issuedAt).replace('T', ' ') }}</time>
        </template>
        <template #actions="{ row: card }">
          <div class="card-row-actions">
          <template v-if="session.has('reservations.manage')">
            <el-button v-if="canSupplementPrintedNumber(card)" :disabled="!canWrite" @click="open(card, 'PRINTED_NUMBER')">补填卡面号</el-button>
            <template v-if="['ISSUED', 'LOST'].includes(card.state)">
              <el-button :disabled="!canWrite" @click="open(card, 'RETURN')">登记已收卡</el-button>
              <el-button :disabled="!canWrite" @click="open(card, 'VOID')">登记已注销</el-button>
              <el-button v-if="card.state === 'ISSUED'" :disabled="!canWrite" @click="open(card, 'LOST')">登记遗失</el-button>
            </template>
          </template>
          <RouterLink v-if="session.has('devices.commands') && card.source === 'DEVICE' && card.chipSerial !== null && ['ISSUED','LOST'].includes(card.state) && canWrite" :to="{ path:'/device-commands/new',query:{kind:'DISABLE',cardId:card.id,stayId:card.stayId} }" class="text-link">用设备逐张注销收卡</RouterLink>
          </div>
        </template>
        <template #expand="{ row: card }">
          <CardIdentity :card="card" />
          <p>原房间 {{ roomLabel(card) }} · {{ card.source === 'MANUAL' ? '人工登记' : '设备来源' }} · {{ card.issueKind === 'NEW' ? '新制' : '增制' }}</p>
          <p>登记发卡人：{{ card.issuedByName ?? '历史未记录' }} · 发卡时间 {{ displayInstant(card.issuedAt) }}</p>
          <p>有效期 {{ displayInstant(card.validFrom) }} 至 {{ displayInstant(card.validUntil) }}</p>
          <p v-if="card.returnRequiredAt && ['ISSUED', 'LOST'].includes(card.state)" class="verification-note">待收回 · {{ card.returnRequiredReason === 'EXTEND' ? '续住后的原卡' : card.returnRequiredReason === 'MOVE' ? '换房后的原卡' : '退房后的原卡' }}</p>
          <RouterLink :to="`/reservations/${card.reservationId}#stay-${card.stayId}`" class="text-link">查看原住宿段</RouterLink>
          <RouterLink :to="`/room-lock-checkout/${card.roomId}`" class="text-link">房间门锁核对与待办</RouterLink>
        </template>
      </DataTable>
    </div>
  </section>
</template>
<style scoped>
h2, p { overflow-wrap: anywhere; }
.card-title { margin: 0; font-size: inherit; font-weight: 500; line-height: inherit; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pending-card { margin-left: 4px; font-size: 12px; }
.card-row-actions { display: flex; align-items: center; gap: 4px; white-space: nowrap; }
.card-row-actions :deep(.el-button + .el-button) { margin-left: 0; }
.card-row-actions .text-link { margin: 0; }
.key-card-filters { display: flex; flex-wrap: wrap; gap: 8px 16px; margin-bottom: 12px; }
.key-card-filters :deep(.el-form-item) { margin: 0; }
.key-card-filters label { display: flex; align-items: center; gap: 8px; }
@media (max-width: 760px) { .card-title { white-space: normal; overflow-wrap: anywhere; } .card-row-actions { flex-wrap: wrap; white-space: normal; } }
</style>
