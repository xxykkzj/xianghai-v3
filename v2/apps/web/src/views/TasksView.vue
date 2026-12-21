<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import EmptyState from '../components/ui/EmptyState.vue';
import StatusBadge from '../components/ui/StatusBadge.vue';
import DataTable from '../components/ui/DataTable.vue';
import type { DataTableColumn } from '../components/ui/data-table';
import { taskStatusTokens } from '../status/tokens';
import {computed,onBeforeUnmount,onMounted,ref,shallowRef,watch} from 'vue';
import {useRouter} from 'vue-router';
import {TaskPageSchema,TaskOptionsSchema,TaskResponseSchema,TaskOperationReceiptSchema,type TaskOptions,type TaskSummary,type TaskCreate} from '@hms/contracts';
import {request,toFailure,type RequestFailure} from '../api';
import {useSession} from '../stores/session';
import {useProtectedOperation} from '../reservations/operation';
import OutcomeNotice from '../components/OutcomeNotice.vue';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
import TaskCreateForm from '../components/tasks/TaskCreateForm.vue';
import {taskRoomLabel,canReassign,taskTypeLabels,taskStatusLabels,displayTime} from '../tasks';
import {canVisit} from '../route-access';
const session=useSession();const router=useRouter();const options=ref<TaskOptions>({buildings:[],assignees:[]});const tasks=ref<TaskSummary[]>([]);const building=ref('');const floor=ref('');const kind=ref('');const status=ref('');const next=ref<string|null>(null);const loading=ref(false);const creating=ref(false);const createMounted=ref(false);const failure=shallowRef<RequestFailure|null>(null);let epoch=0;let controller:AbortController|null=null;let optionsController:AbortController|null=null;
const columns:DataTableColumn[]=[{key:'room',label:'楼栋 / 房号',minWidth:156,mobile:true},{key:'type',label:'类型',width:88,mobile:true},{key:'status',label:'状态',minWidth:130,mobile:true},{key:'assignee',label:'负责人',minWidth:120},{key:'createdAt',label:'创建时间',minWidth:160}];
const rowKey=(task:TaskSummary)=>task.id;
const rowAttrs=(task:TaskSummary)=>({'data-testid':'task-row','data-task-id':task.id});
const floors=computed(()=>options.value.buildings.find(item=>item.id===building.value)?.floors??[]);
const operation=useProtectedOperation('task-create',async body=>{const result=TaskResponseSchema.parse(body);++epoch;controller?.abort();await router.push(`/tasks/${result.task.id}`);},{url:key=>`/api/tasks/operations/${key}`,schema:TaskOperationReceiptSchema});
async function load(more=false){if(!canVisit('/tasks',session.has))return;const authEpoch=session.epoch;const current=++epoch;controller?.abort();controller=new AbortController();loading.value=true;failure.value=null;const query=new URLSearchParams();if(building.value)query.set('buildingId',building.value);if(floor.value)query.set('floorId',floor.value);if(kind.value)query.set('type',kind.value);if(status.value)query.set('status',status.value);if(more&&next.value)query.set('after',next.value);try{const data=await request('/api/tasks'+(query.size?'?'+query.toString():''),TaskPageSchema,{signal:controller.signal});if(current===epoch&&authEpoch===session.epoch&&canVisit('/tasks',session.has)){tasks.value=more?[...tasks.value,...data.tasks]:data.tasks;next.value=data.nextCursor;}}catch(error:unknown){if(current===epoch&&authEpoch===session.epoch){failure.value=toFailure(error);if([401,403].includes(failure.value.httpStatus??0)){tasks.value=[];next.value=null;}}}finally{if(current===epoch)loading.value=false;}}
function chooseBuilding(){floor.value='';void load();}
async function create(value:TaskCreate){await operation.run('/api/tasks',value,TaskResponseSchema);}
function toggleCreate(){if(!session.has('tasks.manage')||operation.blocked.value)return;createMounted.value=true;creating.value=!creating.value;}
async function loadOptions(){if(!canVisit('/tasks',session.has))return;const authEpoch=session.epoch;optionsController?.abort();const current=new AbortController();optionsController=current;try{const result=await request('/api/tasks/options',TaskOptionsSchema,{signal:current.signal});if(!current.signal.aborted&&authEpoch===session.epoch&&canVisit('/tasks',session.has))options.value=result;}catch(error:unknown){if(!current.signal.aborted&&authEpoch===session.epoch)failure.value=toFailure(error);}}
watch([()=>session.epoch,()=>canVisit('/tasks',session.has)],()=>{++epoch;controller?.abort();optionsController?.abort();tasks.value=[];options.value={buildings:[],assignees:[]};next.value=null;failure.value=null;loading.value=false;creating.value=false;createMounted.value=false;if(canVisit('/tasks',session.has)){void load();void loadOptions();}});
onMounted(()=>{void load();void loadOptions();});onBeforeUnmount(()=>{++epoch;controller?.abort();optionsController?.abort();});
</script>
<template><section><PageHeader title="清扫与维修任务" description="清扫来自实际离开，维修与巡房分别处理。" help="确认完成前请核对房间与负责员工。领取、开始、分派与完成操作保留在真实任务详情中。"><template #actions><el-button v-if="session.has('tasks.manage')" :disabled="operation.blocked.value" :aria-expanded="creating" aria-controls="task-create-panel" type="primary" @click="toggleCreate">新建维修或巡房</el-button></template></PageHeader>
<ProtectedOperationNotice :operation="operation"/><OutcomeNotice v-if="failure" :failure="failure"/>
<div v-if="createMounted&&session.has('tasks.manage')" id="task-create-panel" v-show="creating"><el-button size="small" @click="creating=false">收起创建表单</el-button><TaskCreateForm :options="options" :disabled="operation.blocked.value" @create="create"/></div>
<el-form inline class="task-filters" aria-label="任务筛选">
  <el-form-item label="楼栋"><select v-model="building" aria-label="筛选楼栋" @change="chooseBuilding"><option value="">全部楼栋</option><option v-for="item in options.buildings" :key="item.id" :value="item.id">{{item.name}}</option></select></el-form-item>
  <el-form-item label="楼层"><select v-model="floor" aria-label="筛选楼层" @change="load(false)"><option value="">全部楼层</option><option v-for="item in floors" :key="item.id" :value="item.id">{{item.name}}</option></select></el-form-item>
  <el-form-item label="类型"><select v-model="kind" aria-label="筛选任务类型" @change="load(false)"><option value="">全部类型</option><option v-for="(label,value) in taskTypeLabels" :key="value" :value="value">{{label}}</option></select></el-form-item>
  <el-form-item label="状态"><select v-model="status" aria-label="筛选任务状态" @change="load(false)"><option value="">未完成任务</option><option v-for="(label,value) in taskStatusLabels" :key="value" :value="value">{{label}}</option></select></el-form-item>
</el-form>
<DataTable :actions-min-width="132" data-testid="task-list" :rows="tasks" :columns="columns" :row-key="rowKey" :row-attrs="rowAttrs" :loading="loading" :has-more="Boolean(next)" aria-label="清扫与维修任务列表" load-more-label="加载更多任务" @row-click="task=>router.push(`/tasks/${task.id}`)" @load-more="load(true)">
  <template #toolbar><el-button size="small" :loading="loading" @click="load(false)">刷新任务</el-button></template>
  <template #cell="{row:task,column}">
    <RouterLink v-if="column.key==='room'" :to="`/tasks/${task.id}`" :title="`${task.room.buildingName} · ${task.room.floorName} · ${task.room.number}`">{{taskRoomLabel(task.room)}}</RouterLink>
    <span v-else-if="column.key==='type'">{{taskTypeLabels[task.type]}}</span>
    <template v-else-if="column.key==='status'"><StatusBadge :state="taskStatusTokens[task.status]" :label="taskStatusLabels[task.status]"/><StatusBadge v-if="task.blockedReasons.length" state="verify" label="需核对" :title="task.blockedReasons.map(reason=>reason.message).join('；')"/></template>
    <span v-else-if="column.key==='assignee'">{{task.assignee?.name||'尚未领取'}}</span>
    <span v-else-if="column.key==='createdAt'">{{displayTime(task.createdAt)}}</span>
  </template>
  <template #actions="{row:task}">
    <RouterLink v-if="canReassign(task)" class="text-link reassign" :to="`/tasks/${task.id}?action=assign`">改派</RouterLink>
    <RouterLink :to="`/tasks/${task.id}`" class="text-link">查看任务 →</RouterLink>
  </template>
  <template #expand="{row:task}"><p>{{taskRoomLabel(task.room)}} · {{task.room.floorName}} · {{taskTypeLabels[task.type]}}</p><p>{{task.description||'退房后清扫'}}</p><p>{{task.assignee?`负责员工：${task.assignee.name}`:'尚未领取'}}<span v-if="task.completedBy"> · {{task.completedBy.name}} 于 {{displayTime(task.completedAt)}} 完成</span></p><p>创建时间：{{displayTime(task.createdAt)}}</p><p v-for="reason in task.blockedReasons" :key="reason.code" class="verification-note">{{reason.message}}</p></template>
  <template #empty><EmptyState v-if="!loading&&!failure" text="当前筛选下没有任务。"/><span v-else>{{loading?'正在读取任务…':'任务读取失败，请查看上方提示。'}}</span></template>
</DataTable></section></template>
<style scoped>
.reassign { margin-right: 12px; }
.task-filters { display: flex; flex-wrap: wrap; gap: 8px 16px; margin-bottom: var(--space-2); }
.task-filters :deep(.el-form-item) { margin: 0; max-width: 100%; }
.task-filters select { min-width: 100px; max-width: 200px; height: 32px; border: 1px solid var(--temple-line); border-radius: 4px; padding: 4px 8px; color: var(--temple-ink); background: var(--temple-surface); }
#task-create-panel { margin-bottom: var(--space-3); }
@media(max-width:767px) { .task-filters :deep(.el-form-item) { flex: 1 1 45%; } .task-filters :deep(.el-form-item__content) { min-width: 0; } .task-filters select { width: 100%; min-width: 0; } }
</style>
