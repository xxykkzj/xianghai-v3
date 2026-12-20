<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { DocumentAction, PeopleSearch } from '@hms/contracts';
import PageHeader from '../components/ui/PageHeader.vue';
import EmptyState from '../components/ui/EmptyState.vue';
import DataTable from '../components/ui/DataTable.vue';
import type { DataTableColumn } from '../components/ui/data-table';
import StatusBadge from '../components/ui/StatusBadge.vue';
import DocumentInput from '../components/people/DocumentInput.vue';
import PeopleExport from '../components/people/PeopleExport.vue';
import OutcomeNotice from '../components/OutcomeNotice.vue';
import { useSession } from '../stores/session';
import { usePeopleSearch } from '../people/api';
import { useSearchPages } from '../people/search-pages';
import { maskPhone } from '../people/mask-phone';

const session = useSession(), reader = usePeopleSearch();
const pages = useSearchPages(reader, page => page.items, page => page.nextCursor, () => session.has('people.read'));
const query = ref(''), archived = ref(false), selected = ref<string[]>([]), document = ref<DocumentAction>({ action: 'KEEP' });
const columns: DataTableColumn[] = [
  { key: 'name', label: '姓名', minWidth: 160, mobile: true },
  { key: 'gender', label: '性别', width: 100, mobile: true },
  { key: 'phone', label: '联系电话', width: 160, mobile: true },
  { key: 'document', label: '证件', width: 100 },
  { key: 'preferences', label: '偏好', minWidth: 160 },
  { key: 'archived', label: '归档状态', width: 100 },
];
async function search() {
  selected.value = [];
  const input: PeopleSearch = { query: query.value, archived: archived.value, ...(document.value.action === 'SET' ? { document: { type: document.value.type, number: document.value.number } } : {}) };
  await pages.search(input);
}
async function more() { selected.value = []; await pages.more(); }
function toggleSelected(id: string, checked: boolean) { selected.value = checked ? [...new Set([...selected.value, id])] : selected.value.filter(value => value !== id); }
onMounted(search);
</script>

<template>
  <section class="people-page">
    <PageHeader title="客档" description="从客档查看个人偏好和来寺记录。订单中的历史名单保持原样，证件默认打码。">
      <template #actions><div class="form-actions">
        <RouterLink v-if="session.has('people.settings.manage')" to="/people/settings">资料保留与密钥轮换</RouterLink>
        <RouterLink v-if="session.has('people.manage')" to="/people/new">建立客档</RouterLink>
      </div></template>
    </PageHeader>
    <el-form inline class="people-filters" @submit.prevent="search">
      <label class="people-query-field">搜索姓名或联系电话<el-input v-model="query" maxlength="100" autocomplete="off" /></label>
      <el-checkbox v-model="archived">查看已归档客档</el-checkbox>
      <details><summary>按证件精确查找</summary><DocumentInput v-model="document" label="证件查询" /></details>
      <el-button native-type="submit" :loading="reader.loading.value">查询客档</el-button>
    </el-form>
    <OutcomeNotice v-if="reader.failure.value" :failure="reader.failure.value" />
    <PeopleExport :person-ids="selected" compact />
    <DataTable data-testid="people-table" :columns="columns" :rows="pages.rows.value" :row-key="person => person.id" :row-attrs="person => ({ 'data-testid': `person-${person.id}`, 'data-person-id': person.id })" :loading="reader.loading.value" :has-more="!!pages.next.value" aria-label="客档列表" load-more-label="加载更多客档" @load-more="more">
      <template v-if="session.has('people.export')" #selection="{ row }">
        <el-checkbox :model-value="selected.includes(row.id)" :aria-label="`选择导出${row.name}`" @change="(checked: unknown) => toggleSelected(row.id, checked === true)" />
      </template>
      <template #cell="{ row, column }">
        <RouterLink v-if="column.key === 'name'" :to="`/people/${row.id}`" class="cell-text" :title="row.name">{{ row.name }}</RouterLink>
        <span v-else-if="column.key === 'gender'">{{ row.gender === 'MALE' ? '男众' : row.gender === 'FEMALE' ? '女众' : '性别未提供' }}</span>
        <span v-else-if="column.key === 'phone'">{{ row.phone ? maskPhone(row.phone) : '联系电话未提供' }}</span>
        <span v-else-if="column.key === 'document'">{{ row.document.protected ? '已提供' : '未提供' }}</span>
        <span v-else-if="column.key === 'preferences'" class="cell-text" :title="row.preferences.join('、')">{{ row.preferences.join('、') || '未提供' }}</span>
        <StatusBadge v-else-if="column.key === 'archived'" :state="row.archivedAt ? 'closed' : 'available'" :label="row.archivedAt ? '已归档' : '未归档'" />
      </template>
      <template #actions="{ row }"><RouterLink :to="`/people/${row.id}`">查看</RouterLink></template>
      <template #expand="{ row }">
        <div class="people-row-details">
          <p>姓名：{{ row.name }}</p>
          <p>证件：{{ row.document.masked || '未提供' }}</p>
          <p>偏好：{{ row.preferences.join('、') || '未提供' }}</p>
          <p v-if="row.archivedAt">已归档，订单中的历史名单保持原样。</p>
        </div>
      </template>
      <template #empty>
        <EmptyState v-if="pages.succeeded.value && !reader.loading.value" text="没有符合条件的客档。" />
        <p v-else-if="reader.loading.value" role="status">正在读取客档…</p>
      </template>
    </DataTable>
  </section>
</template>
<style scoped>
.people-filters { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); margin-bottom: var(--space-3); }
.people-query-field { display: grid; gap: var(--space-1); width: 240px; max-width: 100%; }
.people-filters details { min-width: 0; max-width: 100%; }
.cell-text { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.people-row-details { overflow-wrap: anywhere; }
.people-row-details p { margin: var(--space-1) 0; }
@media (min-width: 768px) {
  .people-page :deep(.page-header) { margin-bottom: var(--space-2); }
  .people-filters { margin-bottom: var(--space-1); }
  .people-query-field { display: flex; align-items: center; gap: var(--space-2); width: auto; }
  .people-query-field :deep(.el-input) { width: 240px; max-width: 100%; }
}
</style>
