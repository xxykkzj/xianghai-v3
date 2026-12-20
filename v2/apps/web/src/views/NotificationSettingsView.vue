<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import {
    NotificationSettingsResponseSchema,
    NotificationTemplatesResponseSchema,
    NotificationTemplateResponseSchema,
    NotificationOperationReceiptSchema,
    NotificationPreviewResponseSchema,
    SaveNotificationSettingsSchema,
    SaveNotificationTemplateSchema,
    PreviewNotificationTemplateSchema,
    StaffListResponseSchema,
    type NotificationTemplate,
} from '@hms/contracts';
import { request, RequestFailure } from '../api';
import { useLatestRead } from '../integrations/read';
import { useProtectedOperation } from '../reservations/operation';
import { notificationTopics } from '../integrations/safety';
import { useSession } from '../stores/session';
import OutcomeNotice from '../components/OutcomeNotice.vue';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
const session = useSession(),
    epoch = session.epoch,
    settings = useLatestRead(NotificationSettingsResponseSchema),
    templates = useLatestRead(NotificationTemplatesResponseSchema),
    staff = useLatestRead(StaffListResponseSchema);
const recipientIds = ref<string[]>([]),
    template = ref<NotificationTemplate | null>(null),
    previewText = ref(''),
    previewBusy = ref(false),
    previewFailure = shallowRef<RequestFailure | null>(null);
const invalidRecipientIds = computed(() => new Set(settings.value.value?.settings.invalidRecipientStaffIds ?? []));
const recipientOptions = computed(() => {
    const known = staff.value.value?.staff ?? [];
    const knownIds = new Set(known.map((person) => person.id));
    return [
        ...known.map((person) => ({ ...person, unavailable: false })),
        ...recipientIds.value.filter((id) => !knownIds.has(id)).map((id) => ({
            id, name: `${id}（资料不可用）`, enabled: false, roles: [], unavailable: true,
        })),
    ];
});
let alive = true,
    previewSequence = 0;
const operation = useProtectedOperation(
    'notification-settings',
    async (body) => {
        const saved = NotificationSettingsResponseSchema.safeParse(body);
        if (saved.success) {
            settings.invalidate();
            settings.value.value = saved.data;
            recipientIds.value = [...saved.data.settings.recipientStaffIds];
            operation.success.value = '接收员工已保存，新投递将采用此配置。';
            return;
        }
        const result = NotificationTemplateResponseSchema.parse(body);
        template.value = structuredClone(result.template);
        await templates.load('/api/notification-templates');
        operation.success.value = '模板已保存。已开始发送的通知仍使用原模板和接收人快照。';
    },
    { url: (key) => `/api/notifications/operations/${key}`, schema: NotificationOperationReceiptSchema },
);
async function load() {
    const results = await Promise.all([
        settings.load('/api/notification-settings'),
        templates.load('/api/notification-templates'),
        staff.load('/api/staff'),
    ]);
    if (alive && results[0]) recipientIds.value = [...results[0].settings.recipientStaffIds];
}
async function saveRecipients() {
    if (!settings.value.value) return;
    try {
        const body = SaveNotificationSettingsSchema.parse({
            expectedVersion: settings.value.value.settings.version,
            recipientStaffIds: recipientIds.value,
        });
        await operation.run('/api/notification-settings', body, NotificationSettingsResponseSchema, 'PUT');
    } catch {
        operation.failure.value = new RequestFailure(
            'rejected',
            'VALIDATION_ERROR',
            '接收员工不能重复，且不能超过100人。',
        );
    }
}
function edit(item: NotificationTemplate) {
    previewBusy.value = false;
    ++previewSequence;
    previewText.value = '';
    previewFailure.value = null;
    template.value = structuredClone(item);
}
async function saveTemplate() {
    if (!template.value) return;
    try {
        const body = SaveNotificationTemplateSchema.parse({
            expectedVersion: template.value.version,
            enabled: template.value.enabled,
            text: template.value.text,
        });
        await operation.run(
            `/api/notification-templates/${template.value.topic}`,
            body,
            NotificationTemplateResponseSchema,
            'PUT',
        );
    } catch {
        operation.failure.value = new RequestFailure(
            'rejected',
            'VALIDATION_ERROR',
            '模板只允许列出的安全变量，不可包含证件号、完整电话或未知变量。',
        );
    }
}
async function preview() {
    if (!template.value) return;
    const current = ++previewSequence;
    previewBusy.value = true;
    previewFailure.value = null;
    previewText.value = '';
    try {
        const body = PreviewNotificationTemplateSchema.parse({ text: template.value.text });
        const result = await request(
            `/api/notification-templates/${template.value.topic}/preview`,
            NotificationPreviewResponseSchema,
            {
                method: 'POST',
                body,
                ...(session.session ? { csrfToken: session.session.csrfToken } : {}),
                idempotencyKey: crypto.randomUUID(),
            },
        );
        if (alive && epoch === session.epoch && current === previewSequence) previewText.value = result.text;
    } catch (error: unknown) {
        if (alive && epoch === session.epoch && current === previewSequence)
            previewFailure.value =
                error instanceof RequestFailure
                    ? error
                    : new RequestFailure(
                          'rejected',
                          'VALIDATION_ERROR',
                          '模板包含不允许的变量或敏感内容，请修改后再预览。',
                      );
    } finally {
        if (alive && current === previewSequence) previewBusy.value = false;
    }
}
onMounted(load);
onBeforeUnmount(() => {
    alive = false;
    ++previewSequence;
});
</script>
<template>
    <section>
        <PageHeader title="通知接收人与模板">
            <template #actions><RouterLink to="/notifications">通知中心</RouterLink></template>
        </PageHeader>
        <ProtectedOperationNotice :operation="operation" /><OutcomeNotice
            v-if="settings.failure.value"
            :failure="settings.failure.value"
        /><OutcomeNotice v-if="templates.failure.value" :failure="templates.failure.value" /><OutcomeNotice
            v-if="staff.failure.value"
            :failure="staff.failure.value"
        />
        <section class="inventory-panel">
            <h2>前台工作通知接收员工</h2>
            <p>
                只选具有前台岗位、已启用且钉钉身份有效的员工。清空接收人会使后续通知明确失败，不会伪装成无需通知。重试不会替换历史接收人。
            </p>
            <p v-if="invalidRecipientIds.size" class="outcome-notice" role="alert" data-testid="invalid-notification-recipients">
                有收件人已失效。新通知仍会投递给其余仍合格的员工；没有合格员工时会明确失败。
                请取消勾选失效员工后保存。历史投递结果请在通知中心逐人核对。
            </p>
            <fieldset :disabled="operation.blocked.value || !settings.value.value">
                <label v-for="person in recipientOptions" :key="person.id" class="notification-recipient"
                    ><input
                        v-model="recipientIds"
                        type="checkbox"
                        :value="person.id"
                        :disabled="
                            (!person.enabled || !person.roles.includes('FRONT_DESK') || invalidRecipientIds.has(person.id)) &&
                            !recipientIds.includes(person.id)
                        "
                    />{{ person.name }}<span v-if="!person.unavailable && !person.enabled">（已停用）</span
                    ><span v-else-if="!person.unavailable && !person.roles.includes('FRONT_DESK')">（无前台岗位）</span><span v-if="invalidRecipientIds.has(person.id)">（通知接收资格已失效）</span></label
                ><el-button type="primary" @click="saveRecipients">保存通知接收人</el-button>
            </fieldset>
        </section>
        <section class="inventory-panel">
            <h2>安全通知模板</h2>
            <p v-pre>
                可用变量：订单编号 {{ reservationReference }}、房号 {{ roomNumber }}、规则名 {{ ruleName }}、状态
                {{ status }}、系统内链接 {{ internalLink }}、脱敏电话 {{ maskedPhone }}。
            </p>
            <p>不提供证件号码变量，不配置外部群机器人地址。预览仅使用合成资料，不实际发通知。</p>
            <div class="form-actions">
                <el-button
                    v-for="item in templates.value.value?.templates"
                    :key="item.topic"
                    :disabled="operation.blocked.value"
                    @click="edit(item)"
                    >{{ notificationTopics[item.topic] }}</el-button
                >
            </div>
            <fieldset v-if="template" :disabled="operation.blocked.value">
                <h3>{{ notificationTopics[template.topic] }}模板</h3>
                <label><input v-model="template.enabled" type="checkbox" />启用此通知</label
                ><label
                    >通知模板内容<textarea
                        v-model="template.text"
                        rows="6"
                        maxlength="2000"
                        @input="
                            ++previewSequence;
                            previewText = '';
                            previewBusy = false;
                        "
                    />
                </label>
                <div class="form-actions">
                    <el-button :loading="previewBusy" @click="preview">使用合成资料预览</el-button
                    ><el-button type="primary" @click="saveTemplate">保存通知模板</el-button>
                </div>
            </fieldset>
            <OutcomeNotice v-if="previewFailure" :failure="previewFailure" />
            <section v-if="previewText" class="verification-note" data-testid="notification-preview">
                <h3>合成预览 · 未发送</h3>
                <p class="preserve-lines">{{ previewText }}</p>
            </section>
        </section>
    </section>
</template>
