<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import DataTable from '../components/ui/DataTable.vue';
import StatusBadge from '../components/ui/StatusBadge.vue';
import type { DataTableColumn } from '../components/ui/data-table';
import type { StatusToken } from '../status/tokens';
import { computed, onMounted, ref } from 'vue';
import {
    NotificationsResponseSchema,
    NotificationResponseSchema,
    StaffListResponseSchema,
    NotificationOperationReceiptSchema,
    type Notification,
} from '@hms/contracts';
import { useLatestRead } from '../integrations/read';
import { useProtectedOperation } from '../reservations/operation';
import { notificationAction, notificationReason, notificationStates, notificationTopics, notificationRecipientLabels } from '../integrations/safety';
import OutcomeNotice from '../components/OutcomeNotice.vue';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
import { useSession } from '../stores/session';
import { localTime } from '../operations/presentation';
const session = useSession();
const columns: DataTableColumn[] = [
    { key: 'topic', label: '事件', mobile: true, width: 130 },
    { key: 'reference', label: '业务编号', mobile: true, minWidth: 180 },
    { key: 'state', label: '状态', mobile: true, width: 130 },
    { key: 'counts', label: '确认送达 / 失败或失效 / 未知', minWidth: 210 },
    { key: 'time', label: '创建时间', width: 175 },
];
const states: Record<Notification['state'], StatusToken> = { PENDING: 'held', SENT: 'available', FAILED: 'closed', UNKNOWN: 'verify', SKIPPED: 'non-guest' };
const selectedId = ref<string | null>(null);
const reader = useLatestRead(NotificationsResponseSchema),
    detail = useLatestRead(NotificationResponseSchema),
    staff = useLatestRead(StaffListResponseSchema),
    rows = ref<Notification[]>([]),
    state = ref(''),
    next = ref<string | null>(null);
const operation = useProtectedOperation(
    'notification-retry',
    async (body) => {
        const result = NotificationResponseSchema.parse(body);
        // A recovered retry belongs to its original notification, even after the user opens another row.
        if (selectedId.value === result.notification.id) {
            detail.invalidate();
            detail.failure.value = null;
            detail.value.value = result;
        }
        rows.value = rows.value.map((row) => (row.id === result.notification.id ? result.notification : row));
        operation.success.value = '重试请求已接收，送达结果请继续查询。';
    },
    { url: (key) => `/api/notifications/operations/${key}`, schema: NotificationOperationReceiptSchema },
);
const canRetry = computed(() => session.has('notifications.manage') && !detail.loading.value && !detail.failure.value &&
    detail.value.value?.notification.id === selectedId.value && detail.value.value !== null &&
    notificationAction(detail.value.value.notification.state, detail.value.value.notification.recipients) === 'RETRY');
async function load(more = false) {
    const query = new URLSearchParams({ limit: '50' });
    if (state.value) query.set('state', state.value);
    if (more && next.value) query.set('cursor', next.value);
    const result = await reader.load(`/api/notifications?${query}`);
    if (result) {
        rows.value = more ? [...rows.value, ...result.notifications] : result.notifications;
        next.value = result.nextCursor;
    }
}
async function open(id: string) {
    selectedId.value = id;
    detail.invalidate();
    detail.value.value = null;
    detail.failure.value = null;
    staff.value.value = null;
    await Promise.all([detail.load(`/api/notifications/${id}`), staff.load('/api/staff')]);
}
async function retry(value: Notification) {
    if (canRetry.value && !operation.blocked.value && value === detail.value.value?.notification)
        await operation.run(
            `/api/notifications/${value.id}/retry`,
            { expectedVersion: value.version },
            NotificationResponseSchema,
        );
}
function recipientName(id: string) {
    return staff.value.value?.staff.find((person) => person.id === id)?.name ?? `${id}（资料不可用）`;
}
onMounted(() => load());
</script>
<template>
    <section>
        <PageHeader title="通知中心" description="平台受理不等于送达，未读不等于发送失败。" help="平台受理不等于送达。仅“已确认送达”表示投递结果已确认；未读不等于发送失败。">
            <template #actions><div class="form-actions">
                <RouterLink to="/notification-settings">接收人与模板</RouterLink
                ><el-button :loading="reader.loading.value" @click="load()">刷新通知</el-button>
            </div></template>
        </PageHeader>
        <el-form :inline="true" class="notification-filters"><el-form-item><label
            >通知状态<select aria-label="通知状态" v-model="state" @change="load()">
                <option value="">全部状态</option>
                <option v-for="(label, key) in notificationStates" :key="key" :value="key">{{ label }}</option>
            </select></label
        ></el-form-item></el-form><ProtectedOperationNotice :operation="operation" /><OutcomeNotice
            v-if="reader.failure.value"
            :failure="reader.failure.value"
        />
        <DataTable :columns="columns" :rows="rows" :row-key="row => row.id" :row-attrs="row => ({ 'data-testid': `notification-${row.state}`, 'data-notification-id': row.id })" :loading="reader.loading.value" :has-more="Boolean(next)" load-more-label="加载更多通知" aria-label="通知清单" empty-text="当前没有符合条件的通知。" @load-more="load(true)">
            <template #empty>{{ reader.loading.value ? '正在读取通知…' : reader.failure.value ? '通知清单暂时无法读取，请刷新核对。' : '当前没有符合条件的通知。' }}</template>
            <template #cell="{ row, column }">
                <span v-if="column.key === 'topic'">{{ row.topic ? notificationTopics[row.topic] : '非通知事件' }}</span>
                <span v-else-if="column.key === 'reference'" class="business-reference">{{ row.businessReference || '无业务编号' }}</span>
                <StatusBadge v-else-if="column.key === 'state'" :state="states[row.state]" :label="notificationStates[row.state]" />
                <span v-else-if="column.key === 'counts'">{{ row.succeededCount }} / {{ row.failedCount }} / {{ row.unknownCount }}</span>
                <time v-else-if="column.key === 'time'" :datetime="row.createdAt">{{ localTime(row.createdAt) }}</time>
            </template>
            <template #actions="{ row }"><el-button @click="open(row.id)">查看投递记录</el-button></template>
            <template #expand="{ row }">
                <p>{{ row.businessReference || '无业务编号' }}</p>
                <p>确认送达 {{ row.succeededCount }} · 失败或失效 {{ row.failedCount }} · 未知 {{ row.unknownCount }}</p>
                <p>创建时间 {{ localTime(row.createdAt) }} · 最近更新 {{ localTime(row.updatedAt) }}</p>
            </template>
        </DataTable>
        <OutcomeNotice v-if="detail.failure.value" :failure="detail.failure.value" />
        <section v-if="detail.value.value" class="inventory-panel" data-testid="notification-detail">
            <h2>投递记录</h2>
            <p>{{ detail.value.value.notification.businessReference || '无业务编号' }}</p>
            <p>{{ notificationStates[detail.value.value.notification.state] }}</p>
            <p>
                接收员工 {{ detail.value.value.notification.recipientCount }} · 已受理
                {{ detail.value.value.notification.acceptedCount }} · 确认送达
                {{ detail.value.value.notification.succeededCount }} · 失败或失效
                {{ detail.value.value.notification.failedCount }} · 未知
                {{ detail.value.value.notification.unknownCount }} · 无需投递
                {{ detail.value.value.notification.skippedCount }}
            </p>
            <section data-testid="notification-recipients">
                <h3>逐人投递结果</h3>
                <p v-if="!detail.value.value.notification.recipients.length">此记录暂无逐人投递结果，请以当前投递状态为准。</p>
                <ul v-else class="notification-recipient-results">
                    <li v-for="recipient in detail.value.value.notification.recipients" :key="recipient.staffId">
                        <strong>{{ recipientName(recipient.staffId) }}</strong> · {{ notificationRecipientLabels[recipient.outcome] }}
                        <span v-if="recipient.read !== null"> · {{ recipient.read ? '已读' : '未读' }}</span>
                        <p v-if="recipient.safeCode">{{ notificationReason(recipient.safeCode) }}</p>
                    </li>
                </ul>
            </section>
            <p>
                尝试 {{ detail.value.value.notification.attemptCount }} 次<span
                    v-if="detail.value.value.notification.nextAttemptAt"
                >
                    · 下次处理 {{ detail.value.value.notification.nextAttemptAt }}</span
                >
            </p>
            <p v-if="detail.value.value.notification.lastSafeErrorCode">
                原因：{{ notificationReason(detail.value.value.notification.lastSafeErrorCode) }}
            </p>
            <p v-if="detail.value.value.notification.state === 'UNKNOWN'" class="verification-note">
                发送结果未知，不能普通重发。请核对原投递结果，避免重复通知；系统继续保留原记录。
            </p>
            <p v-else-if="detail.value.value.notification.state === 'SENT'">
                已确认送达。再次查询不会重新发送；无需以是否已读判断送达。
            </p>
            <p v-else-if="detail.value.value.notification.state === 'SKIPPED'">
                此事件无需通知，可能不是通知主题或创建时模板未启用。
            </p>
            <p v-else-if="detail.value.value.notification.state === 'FAILED'">
                仅重试投递明确失败的接收人；已成功、未知、接收资格失效和无需投递的接收人不会重发。
            </p>
            <p v-if="detail.value.value.notification.state === 'FAILED' && notificationAction(detail.value.value.notification.state, detail.value.value.notification.recipients) === 'READ'" class="verification-note">
                本次没有可重试的接收人。请到<RouterLink to="/notification-settings">接收人与模板</RouterLink>修正未来通知配置；已确认送达的结果保留，不会重新发送。
            </p>
            <div class="form-actions">
                <el-button :loading="detail.loading.value" @click="open(detail.value.value.notification.id)"
                    >查询原投递结果</el-button
                ><el-button
                    v-if="canRetry"
                    :disabled="operation.blocked.value"
                    @click="retry(detail.value.value.notification)"
                    >重试明确失败的接收人</el-button
                >
            </div>
        </section>
    </section>
</template>
<style scoped>
.business-reference { overflow-wrap: anywhere; }
.notification-filters { margin-bottom: 12px; }
.notification-filters :deep(.el-form-item) { margin: 0; }
.notification-filters label { display: flex; align-items: center; gap: 8px; }
</style>
