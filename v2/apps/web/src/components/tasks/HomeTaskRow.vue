<script setup lang="ts">
import { computed, watch } from 'vue';
import type { TaskResponse, TaskSummary } from '@hms/contracts';
import { useSession } from '../../stores/session';
import { canVisit } from '../../route-access';
import { useTaskAction } from '../../tasks/action';
import { taskTypeLabels, taskStatusLabels } from '../../tasks';
import { taskStatusTokens } from '../../status/tokens';
import type { RequestFailure } from '../../api';
import ProtectedOperationNotice from '../ProtectedOperationNotice.vue';
import OutcomeNotice from '../OutcomeNotice.vue';
import StatusBadge from '../ui/StatusBadge.vue';
import TaskAction from './TaskAction.vue';
const props = defineProps<{ id: string; task: TaskSummary | null; detailFailure: RequestFailure | null; disabled: boolean }>();
const emit = defineEmits<{ recovered: [value: TaskResponse]; protected: [value: { id: string; pending: boolean; busy: boolean; unavailable: boolean }] }>();
const session = useSession();
const controller = useTaskAction(props.id, () => props.task, async value => { emit('recovered', value); });
const operation = controller.operation;
const detailPath = computed(() => `/tasks/${props.id}`);
watch([operation.pendingKey, operation.busy, operation.failure], () => emit('protected', { id: props.id, pending: operation.pendingKey.value !== null, busy: operation.busy.value, unavailable: operation.failure.value?.code === 'RECOVERY_UNAVAILABLE' }), { immediate: true });
</script>
<template>
  <article class="home-task-row" data-testid="housekeeping-task" :data-task-id="id">
    <div v-if="task" class="home-task-summary">
      <div><h3>{{ task.room.number }}</h3><p class="muted">{{ task.room.buildingName }} · {{ task.room.floorName }}</p></div>
      <span>{{ taskTypeLabels[task.type] }}</span>
      <StatusBadge data-testid="home-task-status" :state="taskStatusTokens[task.status]" :label="taskStatusLabels[task.status]" />
      <TaskAction :task="task" :controller="controller" :full="false" :disabled="disabled" />
    </div>
    <div v-else><p class="muted">原任务资料待重新读取；仍可按原编号核对结果。</p><p class="identifier">任务编号：{{ id }}</p></div>
    <p v-if="operation.pendingKey.value" class="verification-note">此任务有结果待核对，完成后消失于未完成列表也须先核对原操作。</p>
    <ProtectedOperationNotice :operation="operation" />
    <OutcomeNotice v-if="detailFailure" :failure="detailFailure" />
    <OutcomeNotice v-if="controller.validationFailure.value" :failure="controller.validationFailure.value" />
    <template v-if="task"><p v-for="reason in task.blockedReasons" :key="reason.code" class="verification-note">{{ reason.message }}</p><p class="muted">{{ task.assignee ? `负责员工：${task.assignee.name}` : '尚未领取' }}</p></template>
    <RouterLink v-if="canVisit(detailPath, session.has)" :to="detailPath" class="text-link">查看任务详情 →</RouterLink>
  </article>
</template>
<style scoped>
.home-task-row{padding:var(--space-4);border-bottom:1px solid var(--temple-line);overflow-wrap:anywhere}.home-task-summary{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr) minmax(0,1fr) minmax(0,2fr);gap:var(--space-3);align-items:center}.home-task-summary h3{margin:0;font-size:16px}.home-task-summary p{margin:var(--space-1) 0}.home-task-row:last-child{border-bottom:0}.home-task-summary :deep(fieldset){grid-column:1/-1}.home-task-summary :deep(.form-actions){flex-wrap:wrap}@media(max-width:767px){.home-task-summary{grid-template-columns:minmax(0,1fr) auto}.home-task-summary>div:first-child{grid-column:1/-1}.home-task-summary :deep(.form-actions){grid-column:1/-1}}
</style>
