<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import DataTable from '../components/ui/DataTable.vue';
import DetailDrawer from '../components/ui/DetailDrawer.vue';
import StatusBadge from '../components/ui/StatusBadge.vue';
import type { DataTableColumn } from '../components/ui/data-table';
import { computed, onMounted, ref, watch } from 'vue';
import { ROLES, type Role, type StaffSummary } from '@hms/contracts';
import { roleLabels } from '../labels';
import { useStaffAccess } from '../staff/access';
import OutcomeNotice from '../components/OutcomeNotice.vue';

const columns: DataTableColumn[] = [
  { key: 'name', label: '姓名', mobile: true },
  { key: 'roles', label: '岗位', mobile: true },
  { key: 'enabled', label: '状态', mobile: true, width: 110 },
];
const { staff, busy, failure, pending, saved, canEdit, load, save, reconcile, initialize } = useStaffAccess();
const draft = ref<{ staffId: string; roles: Role[]; enabled: boolean } | null>(null);
const editing = computed(() => staff.value.find(item => item.id === draft.value?.staffId) ?? null);
const drawerOpen = computed({ get: () => editing.value !== null, set: (value: boolean) => { if (!value) draft.value = null; } });
function edit(item: StaffSummary) {
  draft.value = { staffId: item.id, roles: [...item.roles], enabled: item.enabled };
}
function saveDraft() {
  const item = editing.value, input = draft.value;
  if (!item || !input) return;
  return save({ ...item, roles: [...input.roles], enabled: input.enabled });
}
// A failed read or authorization change also discards the now-inaccessible editor.
watch(editing, item => { if (!item) draft.value = null; }, { flush: 'sync' });
function rolesText(roles: readonly Role[]) { return roles.map(role => roleLabels[role]).join('、') || '岗位待确认'; }
onMounted(initialize);
</script>

<template>
  <section>
    <PageHeader title="员工与岗位" description="核对员工姓名与编号后分配岗位。停用账号或撤销岗位会在下一次请求时生效。">
      <template #actions><el-button :loading="busy" @click="load">刷新员工列表</el-button></template>
    </PageHeader>
    <OutcomeNotice v-if="failure" :failure="failure" :can-reconcile="Boolean(pending) && !busy" @reconcile="reconcile" />
    <p v-if="saved" class="success-notice" role="status">岗位已保存。</p>
    <DataTable :columns="columns" :rows="staff" :row-key="item => item.id" :row-attrs="item => ({ 'data-testid': `staff-${item.id}` })" :loading="busy" aria-label="员工与岗位清单" empty-text="当前没有可读取的员工。">
      <template #empty>{{ busy ? '正在读取员工…' : failure ? '员工清单暂时无法读取，请刷新核对。' : '当前没有可读取的员工。' }}</template>
      <template #cell="{ row, column }">
        <span v-if="column.key === 'name'">{{ row.name }}</span>
        <span v-else-if="column.key === 'roles'">{{ rolesText(row.roles) }}</span>
        <StatusBadge v-else-if="column.key === 'enabled'" :state="row.enabled ? 'available' : 'closed'" :label="row.enabled ? '启用' : '停用'" />
      </template>
      <template #actions="{ row }"><el-button :disabled="!canEdit" @click="edit(row)">编辑岗位</el-button></template>
      <template #expand="{ row }"><p>姓名 {{ row.name }}</p><p>员工编号 {{ row.id }}</p><p>岗位 {{ rolesText(row.roles) }} · {{ row.enabled ? '启用' : '停用' }}</p></template>
    </DataTable>
    <DetailDrawer v-model="drawerOpen" :title="editing ? `${editing.name}的岗位` : '员工岗位'">
      <form v-if="editing && draft" @submit.prevent="saveDraft">
        <fieldset :aria-label="`${editing.name}的岗位`" :disabled="!canEdit">
          <legend>{{ editing.name }}</legend>
          <p class="identifier">{{ editing.id }}</p>
          <div class="role-options">
            <label v-for="role in ROLES" :key="role"><input v-model="draft.roles" type="checkbox" :value="role" />{{ roleLabels[role] }}</label>
          </div>
          <label class="enabled-option"><input v-model="draft.enabled" type="checkbox" />账号启用</label>
          <el-button native-type="submit" type="primary" :disabled="!canEdit">保存岗位</el-button>
        </fieldset>
      </form>
    </DetailDrawer>
  </section>
</template>
