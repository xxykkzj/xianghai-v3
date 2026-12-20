<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { TaskPageSchema, TaskResponseSchema, type TaskResponse, type TaskSummary } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../api';
import { useSession } from '../stores/session';
import { canVisit } from '../route-access';
import { pendingTaskIds } from '../tasks/recovery';
import EmptyState from './ui/EmptyState.vue';
import OutcomeNotice from './OutcomeNotice.vue';
import HomeTaskRow from './tasks/HomeTaskRow.vue';
const session = useSession(), sessionEpoch = session.epoch;
const tasks = ref<TaskSummary[]>([]), pendingIds = ref<string[]>([]), protectedIds = ref<string[]>([]), confirmedIds = ref<string[]>([]);
const snapshots = ref<Record<string, TaskSummary>>({}), detailFailures = shallowRef<Record<string, RequestFailure>>({});
const next = ref<string | null>(null), loading = ref(false), success = ref('');
const failure = shallowRef<RequestFailure | null>(null), recoveryFailure = shallowRef<RequestFailure | null>(null);
let epoch = 0, alive = true, controller: AbortController | null = null;
const active = () => alive && session.epoch === sessionEpoch;
const entries = computed(() => [...new Set([...pendingIds.value, ...tasks.value.map(task => task.id), ...protectedIds.value, ...confirmedIds.value])]);
function scan() {
  if (!session.session || !active()) return;
  const result = pendingTaskIds(session.session.staff.id);
  pendingIds.value = result.ids;
  recoveryFailure.value = result.failure;
}
scan();
function protect(value: { id: string; pending: boolean; busy: boolean; unavailable: boolean }) {
  protectedIds.value = value.pending || value.busy || value.unavailable ? [...new Set([...protectedIds.value, value.id])] : protectedIds.value.filter(id => id !== value.id);
  // A confirmed operation may clear its UUID while a list read is still in flight.
  // Keep the busy controller, but do not retain a storage scope after it was cleared.
  scan();
}
async function load(more = false) {
  if (!active()) return;
  const current = ++epoch;
  controller?.abort();
  const readController = new AbortController();
  controller = readController;
  const isCurrent = () => active() && current === epoch;
  scan();
  loading.value = true;
  failure.value = null;
  try {
    const query = more && next.value ? `?after=${encodeURIComponent(next.value)}` : '';
    const data = await request(`/api/tasks${query}`, TaskPageSchema, { signal: readController.signal });
    if (isCurrent()) {
      const combined = more ? [...tasks.value, ...data.tasks] : data.tasks;
      tasks.value = [...new Map(combined.map(task => [task.id, task])).values()];
      for (const task of tasks.value) snapshots.value[task.id] = task;
      next.value = data.nextCursor;
    }
  } catch (error: unknown) { if (isCurrent()) failure.value = toFailure(error); }
  if (isCurrent()) {
    const missing = pendingIds.value.filter(id => !tasks.value.some(task => task.id === id));
    await Promise.all(missing.map(async id => {
      try {
        const result = await request(`/api/tasks/${id}`, TaskResponseSchema, { signal: readController.signal });
        if (isCurrent()) { snapshots.value[id] = result.task; const errors = { ...detailFailures.value }; delete errors[id]; detailFailures.value = errors; }
      } catch (error: unknown) { if (isCurrent()) detailFailures.value = { ...detailFailures.value, [id]: toFailure(error) }; }
    }));
  }
  if (isCurrent()) loading.value = false;
}
async function recovered(value: TaskResponse) {
  if (!active()) return;
  snapshots.value[value.task.id] = value.task;
  tasks.value = tasks.value.map(task => task.id === value.task.id ? value.task : task);
  confirmedIds.value = [...new Set([...confirmedIds.value, value.task.id])];
  success.value = '操作已确认，任务与当前房态已更新。';
  await load();
  if (active()) confirmedIds.value = confirmedIds.value.filter(id => id !== value.task.id);
}
onMounted(() => { void load(); });
onBeforeUnmount(() => { alive = false; ++epoch; controller?.abort(); });
</script>
<template>
  <section class="housekeeping-home" data-testid="housekeeping-home" aria-labelledby="housekeeping-heading">
    <header><h2 id="housekeeping-heading">我的任务</h2><div class="form-actions"><RouterLink v-if="canVisit('/tasks', session.has)" to="/tasks" class="text-link">全部任务 →</RouterLink><el-button :loading="loading" @click="load()">刷新任务</el-button></div></header>
    <OutcomeNotice v-if="recoveryFailure" :failure="recoveryFailure" />
    <OutcomeNotice v-if="failure" :failure="failure" />
    <p v-if="success" role="status" class="success-notice">{{ success }}</p>
    <p class="muted scope-note">显示全寺未完成任务；是否可领取或完成由当前岗位和任务状态决定。</p>
    <EmptyState v-if="!loading && !failure && !recoveryFailure && !entries.length" text="当前没有未完成任务。" />
    <p v-if="loading && !entries.length" role="status">正在读取任务…</p>
    <div class="home-task-list"><HomeTaskRow v-for="id in entries" :id="id" :key="id" :task="snapshots[id] ?? null" :detail-failure="detailFailures[id] ?? null" :disabled="!!recoveryFailure || !!failure || loading" @recovered="recovered" @protected="protect" /></div>
    <el-button v-if="next" :loading="loading" @click="load(true)">加载更多任务</el-button>
  </section>
</template>
<style scoped>
.housekeeping-home{margin-top:var(--space-4);background:var(--temple-surface);border:1px solid var(--temple-line);border-radius:var(--radius)}header{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:var(--space-3);padding:var(--space-4)}header h2{font-size:18px;margin:0}.scope-note{margin:0 var(--space-4) var(--space-3)}.home-task-list{border-top:1px solid var(--temple-line)}.housekeeping-home>.success-notice,.housekeeping-home>.outcome-notice{margin:var(--space-3) var(--space-4)}
</style>
