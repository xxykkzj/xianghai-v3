<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import { computed, onMounted } from 'vue';
import { useOperationsHealth } from '../operations/health';
import { localTime, operationAlerts } from '../operations/presentation';
import { notificationStates } from '../integrations/safety';
import OutcomeNotice from '../components/OutcomeNotice.vue';
const reader = useOperationsHealth();
const checkpoints = computed(() => reader.value.value ? [
 { name: '每日备份', value: reader.value.value.operations.backup },
 { name: '每月恢复演练', value: reader.value.value.operations.restore },
] : []);
const runStates = { RUNNING: '进行中', SUCCEEDED: '成功', FAILED: '失败' } as const;
const counters = computed(() => Object.entries(notificationStates).map(([state, name]) => ({ name, count: reader.value.value?.outbox.find(row => row.state === state)?.count ?? 0 })));
onMounted(reader.refresh);
</script>
<template>
 <section class="operations-view">
  <PageHeader title="运行与恢复" description="核对备份、恢复演练和未完成的自动处理。此页展示已记录的结果。">
            <template #actions><el-button :loading="reader.loading.value" @click="reader.refresh">刷新运行状态</el-button></template>
        </PageHeader>
  <OutcomeNotice v-if="reader.failure.value" :failure="reader.failure.value" />
  <p v-if="reader.loading.value" role="status">正在读取最新运行状态…</p>
  <div v-if="reader.value.value" data-testid="operations-result" class="operations-result">
   <section v-if="reader.value.value.operations.recoveryRequired" class="outcome-notice" role="alert"><h2>恢复核对尚未完成</h2><p>请由运维完成恢复后的核对和明确放行。</p></section>
   <section v-if="reader.value.value.operations.alerts.length" class="outcome-notice" role="alert"><h2>需要核对</h2><ul><li v-for="alert in reader.value.value.operations.alerts" :key="alert">{{ operationAlerts[alert] }}</li></ul></section>
   <p v-else class="success-notice" role="status">当前没有备份或恢复演练提醒。</p>
   <div class="checkpoint-grid">
    <section v-for="checkpoint in checkpoints" :key="checkpoint.name" class="inventory-panel"><h2>{{ checkpoint.name }}</h2><dl><dt>最近成功</dt><dd>{{ localTime(checkpoint.value.lastSucceededAt) }}</dd><dt>最近开始</dt><dd>{{ localTime(checkpoint.value.lastAttemptAt) }}</dd><dt>最近结果</dt><dd>{{ checkpoint.value.lastState ? runStates[checkpoint.value.lastState] : '暂无记录' }}</dd><dt>本期是否待完成</dt><dd>{{ checkpoint.value.due ? '是，请核对' : '否' }}</dd></dl></section>
   </div>
   <section class="inventory-panel"><h2>通知处理</h2><dl class="notification-counts"><template v-for="counter in counters" :key="counter.name"><dt>{{ counter.name }}</dt><dd>{{ counter.count }} 条</dd></template></dl></section>
   <section class="inventory-panel"><h2>住宿自动规则</h2><p>未解决的处理失败：<strong>{{ reader.value.value.stayRules.unresolvedFailures }}</strong> 条</p><p>最近失败：{{ localTime(reader.value.value.stayRules.latestFailureAt) }}</p><p v-if="reader.value.value.stayRules.unresolvedFailures" class="muted">请核对相关业务记录及规则处理结果。</p></section>
   <p class="inventory-panel">自动清理保持关闭。个人资料保留与清理须按经确认的规则办理。</p>
   <p class="muted">时间按北京时间显示。<RouterLink to="/audit">查询操作审计</RouterLink></p>
  </div>
  <p v-else-if="!reader.loading.value" class="muted">暂未取得运行状态，请重新读取。页面不会将读取失败显示为运行正常。</p>
 </section>
</template>
<style scoped>
.operations-view, .operations-result { min-width: 0; overflow-wrap: anywhere; }
.operations-result { display: grid; gap: 20px; }
.operations-result > .outcome-notice, .operations-result > .success-notice { margin-bottom: 0; }
.checkpoint-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px; }
dl { display: grid; grid-template-columns: minmax(90px, .7fr) minmax(0, 1fr); gap: 10px 16px; margin: 0; }
dt { color: var(--temple-muted); } dd { margin: 0; }
.operations-result .inventory-panel > p + p { margin-top: 10px; }
@media (max-width: 760px) { .checkpoint-grid { grid-template-columns: minmax(0, 1fr); } }
</style>
