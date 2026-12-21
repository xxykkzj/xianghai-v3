<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import StatusBadge from '../components/ui/StatusBadge.vue';
import { taskStatusTokens } from '../status/tokens';
import {onBeforeUnmount,onMounted,ref,shallowRef} from 'vue';
import {useRoute} from 'vue-router';
import {TaskResponseSchema,TaskOptionsSchema,type TaskResponse,type TaskOptions} from '@hms/contracts';
import {request,toFailure,type RequestFailure} from '../api';
import {useTaskAction} from '../tasks/action';
import TaskAction from '../components/tasks/TaskAction.vue';
import OutcomeNotice from '../components/OutcomeNotice.vue';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
import {canReassign,taskTypeLabels,taskStatusLabels,displayTime} from '../tasks';
const route=useRoute();
const id=String(route.params['id']);const value=shallowRef<TaskResponse|null>(null);const options=ref<TaskOptions>({buildings:[],assignees:[]});const loading=ref(false);const failure=shallowRef<RequestFailure|null>(null);let epoch=0;let controller:AbortController|null=null;const optionsController=new AbortController();
const taskAction=useTaskAction(id,()=>value.value?.task??null,async body=>{++epoch;controller?.abort();value.value=body;loading.value=false;});
const operation=taskAction.operation;
async function load(openAssignment = false) {
  const current = ++epoch;
  controller?.abort();
  controller = new AbortController();
  loading.value = true;
  failure.value = null;
  taskAction.reset();
  try {
    const data = await request(`/api/tasks/${id}`, TaskResponseSchema, { signal: controller.signal });
    if (current !== epoch) return;
    value.value = data;
    if (openAssignment && canReassign(data.task) && !operation.blocked.value) taskAction.choose('assign');
  } catch (error: unknown) {
    if (current === epoch) failure.value = toFailure(error);
  } finally {
    if (current === epoch) loading.value = false;
  }
}
onMounted(async()=>{void load(route.query['action']==='assign');try{options.value=await request('/api/tasks/options',TaskOptionsSchema,{signal:optionsController.signal});}catch(error:unknown){if(!optionsController.signal.aborted)failure.value=toFailure(error);}});onBeforeUnmount(()=>{++epoch;controller?.abort();optionsController.abort();});
const roomStates={AVAILABLE:'可入住',CLOSED:'停用',IN_HOUSE:'在住',NEEDS_CLEANING:'待清扫',HELD:'已预留',NON_GUEST:'辅助房'} as const;
</script>
<template><section class="task-details"><PageHeader title="任务详情"><template #actions><div class="form-actions"><RouterLink to="/tasks" class="text-link">返回任务列表</RouterLink><el-button :disabled="operation.busy.value" :loading="loading" @click="load()">重新读取任务</el-button></div></template></PageHeader><ProtectedOperationNotice :operation="operation"/><OutcomeNotice v-if="failure" :failure="failure"/><OutcomeNotice v-if="taskAction.validationFailure.value" :failure="taskAction.validationFailure.value"/>
<article v-if="value" class="inventory-panel" data-testid="task-detail"><div class="task-card-header"><h2>{{value.task.room.number}} · {{taskTypeLabels[value.task.type]}}</h2><StatusBadge data-testid="task-status" :state="taskStatusTokens[value.task.status]" :label="taskStatusLabels[value.task.status]" /></div><p>{{value.task.room.buildingName}} · {{value.task.room.floorName}}</p><p>{{value.task.description||'退房后清扫'}}</p><p>负责员工：{{value.task.assignee?.name||'尚未领取'}}</p><p v-if="value.task.completedBy">完成员工：{{value.task.completedBy.name}} · {{displayTime(value.task.completedAt)}}</p><p data-testid="task-room-state" class="verification-note">当前房态：{{roomStates[value.roomState.baseState]}}。清扫完成仍须没有其他停用，房间才可入住。</p><p v-for="item in value.task.blockedReasons" :key="item.code" class="verification-note">{{item.message}}</p>
<TaskAction :task="value.task" :controller="taskAction" :assignees="options.assignees" /></article></section></template>
