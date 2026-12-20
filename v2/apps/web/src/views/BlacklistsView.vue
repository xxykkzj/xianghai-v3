<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, useId } from 'vue';
import { BlacklistEntryResponseSchema, BlacklistMutationResponseSchema, CreateBlacklistEntrySchema, UpdateBlacklistEntrySchema, type DocumentAction } from '@hms/contracts';
import PageHeader from '../components/ui/PageHeader.vue';
import DataTable from '../components/ui/DataTable.vue';
import type { DataTableColumn } from '../components/ui/data-table';
import StatusBadge from '../components/ui/StatusBadge.vue';
import EmptyState from '../components/ui/EmptyState.vue';
import { useLatestRead } from '../integrations/read';
import { useBlacklistOperation, useBlacklistSearch } from '../blacklists/api';
import { useSession } from '../stores/session';
import { useSearchPages } from '../people/search-pages';
import { RequestFailure } from '../api';
import DocumentInput from '../components/people/DocumentInput.vue';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
import OutcomeNotice from '../components/OutcomeNotice.vue';

const session = useSession(), reader = useBlacklistSearch(), detail = useLatestRead(BlacklistEntryResponseSchema);
const pages = useSearchPages(reader, page => page.entries, page => page.nextCursor, () => session.has('blacklist.manage'));
const selected = shallowRef<ReturnType<typeof BlacklistEntryResponseSchema.parse>['entry'] | null>(null);
const requestedSelectionId = ref<string | null>(null);
const query = ref(''), activeFilter = ref<'true' | 'false' | 'all'>('true'), name = ref(''), dharmaName = ref(''), phone = ref(''), reason = ref(''), active = ref(true), document = ref<DocumentAction>({ action: 'KEEP' }), problem = ref('');
const blocked = computed(() => operation.blocked.value || detail.loading.value || (requestedSelectionId.value !== null && selected.value?.id !== requestedSelectionId.value));
const maintenanceHeading = ref<HTMLElement | null>(null), filterId = useId();
const columns: DataTableColumn[] = [
  { key: 'name', label: '姓名', minWidth: 180, mobile: true },
  { key: 'reason', label: '原因', minWidth: 300, mobile: true },
  { key: 'active', label: '状态', width: 100, mobile: true },
];
let applied: { search?: string; active: 'true' | 'false' | 'all' } = { active: 'true' };
function clearFields() { selected.value = null; name.value = ''; dharmaName.value = ''; phone.value = ''; reason.value = ''; active.value = true; document.value = { action: 'KEEP' }; problem.value = ''; }
function reset() {
  if (operation.blocked.value) return;
  detail.invalidate(); detail.value.value = null; detail.failure.value = null;
  requestedSelectionId.value = null; clearFields();
}
function apply(entry: NonNullable<typeof selected.value>) { requestedSelectionId.value = entry.id; selected.value = entry; name.value = entry.name; dharmaName.value = entry.dharmaName ?? ''; phone.value = entry.phone ?? ''; reason.value = entry.reason; active.value = entry.active; document.value = { action: 'KEEP' }; problem.value = ''; }
async function select(id: string) {
  if (operation.blocked.value) return;
  requestedSelectionId.value = id; clearFields(); detail.value.value = null;
  const result = await detail.load(`/api/blacklist-entries/${id}`);
  if (result && requestedSelectionId.value === id && result.entry.id === id) { apply(result.entry); await nextTick(); maintenanceHeading.value?.focus(); maintenanceHeading.value?.scrollIntoView({ block: 'start' }); }
}
async function search() { applied = { search: query.value, active: activeFilter.value }; await pages.search(applied); }
const operation = useBlacklistOperation('maintenance', async body => {
  const result = BlacklistMutationResponseSchema.parse(body);
  requestedSelectionId.value = result.entry.id; clearFields(); detail.value.value = null;
  const refreshed = await detail.load(`/api/blacklist-entries/${result.entry.id}`);
  if (refreshed && refreshed.entry.id === requestedSelectionId.value) apply(refreshed.entry);
  await pages.search(applied);
  operation.success.value = '黑名单记录已保存；后续匹配会按最新记录重新核对。';
});
async function save() {
  if (blocked.value) return;
  const body = { name: name.value, dharmaName: dharmaName.value || null, phone: phone.value || null, reason: reason.value, document: !selected.value && document.value.action === 'KEEP' ? { action: 'CLEAR' } : document.value };
  const parsed = selected.value ? UpdateBlacklistEntrySchema.safeParse({ ...body, expectedVersion: selected.value.version, active: active.value }) : CreateBlacklistEntrySchema.safeParse(body);
  if (!parsed.success) { problem.value = parsed.error.issues[0]?.message ?? '请核对黑名单资料。'; return; }
  problem.value = '';
  if (!name.value.trim()) { detail.failure.value = new RequestFailure('rejected', 'VALIDATION_ERROR', '请填写姓名。'); return; }
  await operation.run(selected.value ? `/api/blacklist-entries/${selected.value.id}` : '/api/blacklist-entries', parsed.data, BlacklistMutationResponseSchema, selected.value ? 'PUT' : 'POST');
}
onMounted(search);
</script>

<template>
  <section class="people-page">
    <PageHeader title="黑名单" description="黑名单确认命中与疑似命中分别核对。" help="姓名相似属于疑似命中；可靠证件匹配属于确认命中。只有被命中的个人需要处理，其他团员可继续办理。"><template #actions><RouterLink to="/blacklists/import">从 Excel 导入</RouterLink></template></PageHeader>
    <ProtectedOperationNotice :operation="operation" />
    <OutcomeNotice v-if="reader.failure.value" :failure="reader.failure.value" />
    <OutcomeNotice v-if="detail.failure.value" :failure="detail.failure.value" />
    <el-form inline class="blacklist-filters" @submit.prevent="search">
      <label>搜索姓名或法名<el-input v-model="query" maxlength="100" autocomplete="off" /></label>
      <label :for="filterId">记录状态<el-select :id="filterId" v-model="activeFilter"><el-option label="启用" value="true" /><el-option label="停用" value="false" /><el-option label="全部" value="all" /></el-select></label>
      <el-button native-type="submit" :loading="reader.loading.value">查询黑名单</el-button>
    </el-form>
    <DataTable data-testid="blacklists-table" :columns="columns" :rows="pages.rows.value" :row-key="entry => entry.id" :row-attrs="entry => ({ 'data-testid': `blacklist-${entry.id}`, 'data-blacklist-id': entry.id })" :loading="reader.loading.value" :has-more="!!pages.next.value" aria-label="黑名单列表" load-more-label="加载更多黑名单" @load-more="pages.more">
      <template #cell="{ row, column }">
        <span v-if="column.key === 'name'" class="cell-text" :title="row.name">{{ row.name }}</span>
        <span v-else-if="column.key === 'reason'" class="cell-text" :title="row.reason">{{ row.reason }}</span>
        <StatusBadge v-else-if="column.key === 'active'" :state="row.active ? 'verify' : 'closed'" :label="row.active ? '启用' : '已停用'" />
      </template>
      <template #actions="{ row }"><el-button size="small" :disabled="operation.blocked.value" :aria-label="`维护${row.name}`" @click="select(row.id)">维护</el-button></template>
      <template #expand="{ row }">
        <div class="blacklist-row-details">
          <p>姓名：{{ row.name }}</p>
          <p v-if="row.dharmaName">法名：{{ row.dharmaName }}</p>
          <p>{{ row.phone || '无联系电话' }} · {{ row.document.masked || (row.hasLegacyDocument ? '旧资料仅有核对摘要' : '无证件') }}</p>
          <p>列入原因：{{ row.reason }}</p>
        </div>
      </template>
      <template #empty><EmptyState v-if="pages.succeeded.value && !reader.loading.value" text="没有符合条件的黑名单记录。" /><p v-else-if="reader.loading.value" role="status">正在读取黑名单…</p></template>
    </DataTable>
    <section class="inventory-panel blacklist-maintenance">
      <div class="page-heading"><h2 ref="maintenanceHeading" tabindex="-1">{{ requestedSelectionId ? '维护黑名单记录' : '新增黑名单记录' }}</h2><el-button v-if="requestedSelectionId" :disabled="operation.blocked.value" @click="reset">改为新增记录</el-button></div>
      <p v-if="requestedSelectionId && !selected && !detail.loading.value" class="verification-note">当前选择的记录尚未读取成功，请重新选择并核对后再保存；如需新增，请明确改为新增记录。</p>
      <p v-if="selected?.hasLegacyDocument" class="verification-note">此旧记录只有证件核对摘要，无法查看或推测原文。保留即可继续核对；如有可靠新证件，可明确更正。</p>
      <form class="inventory-form" @submit.prevent="save"><fieldset :disabled="blocked">
        <label>姓名<input v-model="name" maxlength="100" required autocomplete="off" /></label>
        <label>法名<input v-model="dharmaName" maxlength="100" autocomplete="off" /></label>
        <label>联系电话<input v-model="phone" maxlength="40" type="tel" autocomplete="off" /></label>
        <DocumentInput v-model="document" :existing="selected?.document" :legacy="selected?.hasLegacyDocument ?? false" />
        <label>列入原因<textarea v-model="reason" rows="3" maxlength="500" required autocomplete="off" /></label>
        <label v-if="selected" class="checkbox-label"><input v-model="active" type="checkbox" />启用此记录</label>
        <p v-if="problem" role="alert" class="danger-text">{{ problem }}</p>
        <el-button native-type="submit" type="primary">保存黑名单记录</el-button>
      </fieldset></form>
    </section>
  </section>
</template>
<style scoped>
.blacklist-filters { display: flex; flex-wrap: wrap; align-items: end; gap: var(--space-3); margin-bottom: var(--space-3); }
.blacklist-filters label { display: grid; gap: var(--space-1); width: 240px; max-width: 100%; }
.cell-text { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.blacklist-row-details { overflow-wrap: anywhere; }
.blacklist-row-details p { margin: var(--space-1) 0; }
.blacklist-maintenance { margin-top: var(--space-4); }
</style>
