<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import DataTable from '../components/ui/DataTable.vue';
import type { DataTableColumn } from '../components/ui/data-table';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { auditEntities, auditTarget, useAuditTrail } from '../operations/audit';
import { auditAction, auditFacts, localTime } from '../operations/presentation';
import { notificationTopics } from '../integrations/safety';
import { RequestFailure } from '../api';
import OutcomeNotice from '../components/OutcomeNotice.vue';
const route = useRoute(), router = useRouter(), reader = useAuditTrail();
const columns: DataTableColumn[] = [
 { key: 'time', label: '操作时间', mobile: true, width: 185 },
 { key: 'actor', label: '操作者', mobile: true, minWidth: 140 },
 { key: 'action', label: '动作', mobile: true, minWidth: 180 },
 { key: 'object', label: '对象', minWidth: 220 },
];
const entityType = ref('reservation'), entityId = ref(''), validation = ref<RequestFailure | null>(null);
const rows = computed(() => reader.events.value.map(event => ({ ...event, title: auditAction(event.action), facts: auditFacts(event.before_after) })));
watch(() => [route.params['entityType'], route.params['entityId']], ([type, id]) => {
 if (typeof type !== 'string' || typeof id !== 'string') return;
 entityType.value = type; entityId.value = id;
 void reader.load({ entityType: type, id });
}, { immediate: true });
watch(entityType, value => {
 if (value === 'notification_settings') entityId.value = 'singleton';
 else if (entityId.value === 'singleton') entityId.value = '';
});
async function query() {
 validation.value = null;
 const target = auditTarget(entityType.value, entityId.value.trim());
 if (!target) { validation.value = new RequestFailure('rejected', 'VALIDATION_ERROR', '请选择查询对象并填写有效的记录编号。'); return; }
 const path = `/audit/${target.entityType}/${encodeURIComponent(target.id)}`;
 if (route.path === path) await reader.load(target); else await router.push(path);
}
</script>
<template>
 <section class="audit-view">
  <PageHeader title="操作审计" description="按记录编号核对操作人、时间及前后状态。" help="按记录编号核对谁在何时办理了什么，以及允许展示的前后状态。记录按入库时间从早到晚排列。">
            <template #actions><RouterLink to="/operations">运行与恢复</RouterLink></template>
        </PageHeader>
  <el-form :inline="true" class="audit-query" @submit.prevent="query">
   <el-form-item><label>查询对象<select v-model="entityType"><option v-for="(label, value) in auditEntities" :key="value" :value="value">{{ label }}</option></select></label></el-form-item>
   <el-form-item><label v-if="entityType === 'notification_template'">通知类型<select v-model="entityId"><option value="">请选择</option><option v-for="(label, value) in notificationTopics" :key="value" :value="value">{{ label }}</option></select></label>
   <p v-else-if="entityType === 'notification_settings'" class="muted">查询全院通知设置记录。</p>
   <label v-else>记录编号<input v-model="entityId" required maxlength="36" autocomplete="off" spellcheck="false" placeholder="从对应记录复制编号" /></label></el-form-item>
   <el-form-item><el-button native-type="submit" type="primary" :loading="reader.loading.value">查询记录</el-button></el-form-item>
  </el-form>
  <OutcomeNotice v-if="validation" :failure="validation" />
  <OutcomeNotice v-if="reader.failure.value" :failure="reader.failure.value" />
  <section v-if="reader.staffFailure.value" class="outcome-notice" role="alert"><h2>员工名称暂时无法读取</h2><p>操作记录仍可核对，操作者暂显示“员工资料不可用”。重新查询可再次读取名称。</p></section>
  <p v-if="reader.staffLoading.value" class="muted" role="status">正在核对操作者姓名…</p>
  <p v-if="reader.loading.value" role="status">正在读取操作记录…</p>
  <template v-if="reader.loaded.value">
   <p class="audit-count" role="status">已读取 {{ rows.length }} 条记录<span v-if="reader.nextCursor.value">，还有较新的记录</span><span v-else>，已到末页</span>。</p>
   <DataTable :columns="columns" :rows="rows" :row-key="event => event.id" :row-attrs="event => ({ 'data-testid': 'audit-event', 'data-event-id': event.id })" :loading="reader.loading.value" :has-more="Boolean(reader.nextCursor.value)" load-more-label="加载较新的记录" aria-label="操作审计记录" empty-text="该对象暂无操作记录。请核对查询对象和记录编号。" @load-more="reader.more">
    <template #cell="{ row: event, column }">
     <time v-if="column.key === 'time'" :datetime="event.occurred_at">{{ localTime(event.occurred_at) }}</time>
     <span v-else-if="column.key === 'actor'">{{ reader.actorName(event.actor_id) }}</span>
     <span v-else-if="column.key === 'action'">{{ event.title }}</span>
     <span v-else-if="column.key === 'object'" class="audit-object">{{ auditEntities[event.entity_type as keyof typeof auditEntities] ?? '已记录对象' }} · {{ event.entity_id }}</span>
    </template>
    <template #expand="{ row: event }">
     <dl><dt>操作者</dt><dd>{{ reader.actorName(event.actor_id) }}</dd><dt>操作时间</dt><dd>{{ localTime(event.occurred_at) }}</dd><dt>入库时间</dt><dd>{{ localTime(event.recorded_at) }}</dd><dt>对象</dt><dd>{{ auditEntities[event.entity_type as keyof typeof auditEntities] ?? '已记录对象' }} · {{ event.entity_id }}</dd></dl>
     <ul v-if="event.facts.length" class="audit-facts"><li v-for="(fact, index) in event.facts" :key="index">{{ fact }}</li></ul>
     <p v-else class="muted">该条记录没有可公开展示的状态摘要。</p>
    </template>
   </DataTable>
  </template>
  <p v-else-if="!reader.loading.value && !reader.failure.value" class="muted">选择对象并填写记录编号后查询。</p>
  <p v-if="['room','person','reservation'].includes(entityType)" class="audit-note muted">关联历史依据已记录的对象关系；更早订单操作请查看订单记录。同次操作涉及其他人的私人资料不会在这里展示。</p>
  <p class="audit-note muted">时间按北京时间显示。历史备注、证件原文和受保护正文不在本页展示。操作者名称采用当前员工目录，未记录员工的操作显示为系统处理。</p>
 </section>
</template>
<style scoped>
.audit-view { min-width: 0; overflow-wrap: anywhere; }
.audit-query { display: flex; flex-wrap: wrap; align-items: end; gap: 8px 16px; margin-bottom: 12px; }
.audit-query :deep(.el-form-item) { margin: 0; }
.audit-query label { display: flex; align-items: center; gap: 8px; }
.audit-query input { width: 320px; max-width: 100%; }
.audit-object { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
dl { display: grid; grid-template-columns: 70px minmax(0, 1fr); gap: 6px 12px; }
dt { color: var(--temple-muted); }
dd { margin: 0; }
.audit-facts { padding-left: 20px; }
.audit-note { margin-top: 24px; font-size: 12px; }
.audit-count { margin-top: 12px; }
@media (max-width: 760px) { .audit-query :deep(.el-form-item), .audit-query label { width: 100%; } .audit-query label { flex-wrap: wrap; } .audit-query input { width: 100%; } }
</style>
