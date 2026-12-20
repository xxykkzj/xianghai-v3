<script setup lang="ts">
import { computed, onMounted, watch } from 'vue';
import { ApprovalsResponseSchema, NotificationsResponseSchema } from '@hms/contracts';
import { useLatestRead } from '../../integrations/read';
import { useOperationsHealth } from '../../operations/health';
import { canVisit } from '../../route-access';
import { useSession } from '../../stores/session';
import OutcomeNotice from '../OutcomeNotice.vue';

const session = useSession(), epoch = session.epoch;
const approvals = useLatestRead(ApprovalsResponseSchema);
const notifications = useLatestRead(NotificationsResponseSchema);
const health = useOperationsHealth();
const admin = computed(() => session.roles.includes('ADMIN') && session.epoch === epoch);
const canApprovals = computed(() => admin.value && canVisit('/approvals', session.has));
const canNotifications = computed(() => admin.value && canVisit('/notifications', session.has));
const canHealth = computed(() => admin.value && canVisit('/operations', session.has));
const approvalAttention = computed(() => !!approvals.value.value?.approvals.length);
const notificationAttention = computed(() => !!notifications.value.value?.notifications.length);
const healthAttention = computed(() => {
    const value = health.value.value;
    return !!value && (value.operations.alerts.length > 0 || value.operations.recoveryRequired || value.stayRules.unresolvedFailures > 0
        || value.outbox.some(row => (row.state === 'FAILED' || row.state === 'UNKNOWN') && row.count > 0));
});
const loading = computed(() => approvals.loading.value || notifications.loading.value || health.loading.value);
const visible = computed(() => loading.value || approvalAttention.value || notificationAttention.value || healthAttention.value
    || !!approvals.failure.value || !!notifications.failure.value || !!health.failure.value);

async function refresh() {
    // An unsuccessful repeat read must not leave a previous success or alert on screen.
    approvals.value.value = null;
    notifications.value.value = null;
    await Promise.all([
        canApprovals.value ? approvals.load('/api/approvals?needsAttention=true&limit=1') : Promise.resolve(),
        canNotifications.value ? notifications.load('/api/notifications?state=FAILED&limit=1') : Promise.resolve(),
        canHealth.value ? health.refresh() : Promise.resolve(),
    ]);
}
watch(() => [canApprovals.value, canNotifications.value, canHealth.value], () => {
    if (!canApprovals.value) { approvals.invalidate(); approvals.value.value = null; approvals.failure.value = null; }
    if (!canNotifications.value) { notifications.invalidate(); notifications.value.value = null; notifications.failure.value = null; }
    if (!canHealth.value) { health.invalidate(); health.value.value = null; health.failure.value = null; }
}, { flush: 'sync' });
onMounted(refresh);
</script>

<template>
    <section v-if="admin && visible" class="admin-attention" data-testid="admin-needs-attention" aria-labelledby="admin-attention-heading">
        <div class="attention-heading">
            <h2 id="admin-attention-heading">需要留意</h2>
            <el-button :loading="loading" @click="refresh">刷新提醒</el-button>
        </div>
        <p v-if="loading" class="muted" role="status">正在核对需要留意的事项…</p>
        <div v-if="canApprovals" data-testid="attention-approvals">
            <RouterLink v-if="approvalAttention" to="/approvals">有需要人工处理的住宿审批</RouterLink>
            <template v-if="approvals.failure.value">
                <p>住宿审批读取未完成，请重新读取。</p>
                <OutcomeNotice :failure="approvals.failure.value" />
            </template>
        </div>
        <div v-if="canNotifications" data-testid="attention-notifications">
            <RouterLink v-if="notificationAttention" to="/notifications">有发送失败的通知</RouterLink>
            <template v-if="notifications.failure.value">
                <p>通知状态读取未完成，请重新读取。</p>
                <OutcomeNotice :failure="notifications.failure.value" />
            </template>
        </div>
        <div v-if="canHealth" data-testid="attention-health">
            <RouterLink v-if="healthAttention" to="/operations">运行状态有异常，查看运行与恢复</RouterLink>
            <template v-if="health.failure.value">
                <p>运行状态读取未完成，请重新读取。</p>
                <OutcomeNotice :failure="health.failure.value" />
            </template>
        </div>
    </section>
</template>

<style scoped>
.admin-attention { margin-top: 20px; padding: 16px; border: 1px solid var(--temple-line); border-radius: var(--radius); background: var(--temple-surface); }
.attention-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.attention-heading h2 { margin: 0; font-size: 18px; }
.admin-attention > div:not(.attention-heading) { margin-top: 8px; }
</style>
