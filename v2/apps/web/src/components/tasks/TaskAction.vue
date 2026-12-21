<script setup lang="ts">
import { computed } from 'vue';
import type { TaskStaff, TaskSummary } from '@hms/contracts';
import type { TaskActionController } from '../../tasks/action';
import { taskTypeLabels } from '../../tasks';
const props = withDefaults(defineProps<{ task: TaskSummary; controller: TaskActionController; full?: boolean; assignees?: TaskStaff[]; disabled?: boolean }>(), { full: true, assignees: () => [], disabled: false });
const blocked = computed(() => props.disabled || props.controller.operation.blocked.value);
const assigneeId = computed({
  get: () => props.controller.assigneeId.value,
  set: (id: string) => props.controller.setAssigneeId(id),
});
const primary = computed(() => !props.task.assignee && props.task.allowedActions.includes('CLAIM') ? 'CLAIM' : props.task.allowedActions.includes('START') ? 'START' : props.task.allowedActions.includes('COMPLETE') ? 'COMPLETE' : null);
</script>
<template>
  <div class="form-actions">
    <el-button v-if="task.allowedActions.includes('CLAIM') && (full || primary === 'CLAIM')" :disabled="blocked" @click="controller.act('claim')">领取任务</el-button>
    <el-button v-if="task.allowedActions.includes('START') && (full || primary === 'START')" :disabled="blocked" @click="controller.act('start')">开始任务</el-button>
    <el-button v-if="task.allowedActions.includes('COMPLETE') && (full || primary === 'COMPLETE')" type="primary" :disabled="blocked" @click="controller.choose('complete')">{{ task.type === 'MAINTENANCE' ? '结束维修' : '完成任务' }}</el-button>
    <el-button v-if="full && task.allowedActions.includes('ASSIGN')" :disabled="blocked" @click="controller.choose('assign')">{{ task.assignee ? '改派' : '分派员工' }}</el-button>
    <el-button v-if="full && task.allowedActions.includes('CANCEL')" :disabled="blocked" @click="controller.choose('cancel')">取消任务</el-button>
  </div>
  <fieldset v-if="controller.action.value" class="inventory-form" :disabled="blocked">
    <legend>{{ controller.action.value === 'complete' ? '确认实际完成' : controller.action.value === 'assign' ? '分派任务' : '取消任务' }}</legend>
    <template v-if="controller.action.value === 'complete'">
      <p v-if="task.type === 'MAINTENANCE'" class="verification-note">请确认维修已实际完成。只解除本任务关联停用，独立停用与待清扫继续保留。</p>
      <label class="check-label"><input :checked="controller.confirmed.value" type="checkbox" @change="controller.setConfirmed(($event.target as HTMLInputElement).checked)" />确认此房{{ taskTypeLabels[task.type] }}已实际完成</label>
    </template>
    <label v-if="controller.action.value === 'assign'">负责员工
      <select v-model="assigneeId" aria-label="负责员工">
        <option value="">取消分派</option>
        <option v-if="task.assignee && !assignees.some(item => item.id === task.assignee?.id)"
          :value="task.assignee.id" disabled>{{ task.assignee.name }}</option>
        <option v-for="item in assignees" :key="item.id" :value="item.id">{{ item.name }}</option>
      </select>
    </label>
    <label v-if="controller.action.value === 'cancel'">取消任务原因<textarea :value="controller.reason.value" maxlength="300" @input="controller.setReason(($event.target as HTMLTextAreaElement).value)" /></label>
    <div class="form-actions">
      <el-button type="primary" :disabled="controller.action.value === 'complete' && !controller.confirmed.value" @click="controller.submit">{{ controller.action.value === 'complete' ? '确认完成任务' : controller.action.value === 'assign' ? '确认分派' : '确认取消任务' }}</el-button>
      <el-button @click="controller.reset">返回核对</el-button>
    </div>
  </fieldset>
</template>
