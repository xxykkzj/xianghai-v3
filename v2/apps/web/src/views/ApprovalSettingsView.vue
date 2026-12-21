<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue';
import {
    ApprovalStreamStatusSchema,
    ApprovalMappingsResponseSchema,
    ApprovalMappingResponseSchema,
    ApprovalBackfillResponseSchema,
    ApprovalOperationReceiptSchema,
    SaveApprovalMappingSchema,
    CreateApprovalBackfillSchema,
    type ApprovalMapping,
    type ApprovalMappingInput,
    type ApprovalSelector,
} from '@hms/contracts';
import { RequestFailure } from '../api';
import { useLatestRead } from '../integrations/read';
import { useProtectedOperation } from '../reservations/operation';
import { useSession } from '../stores/session';
import OutcomeNotice from '../components/OutcomeNotice.vue';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
const session = useSession(),
    reader = useLatestRead(ApprovalMappingsResponseSchema),
    backfillReader = useLatestRead(ApprovalBackfillResponseSchema);
const stream = useLatestRead(ApprovalStreamStatusSchema);
const connection = computed(() => stream.failure.value ? null : stream.value.value);
const eventTime = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium', hour12: false,
});
let poll: ReturnType<typeof setInterval> | undefined;
function refreshStream() {
    if (!stream.loading.value) void stream.load('/api/approval-stream-status');
}
onMounted(() => {
    if (!session.has('approval.mappings.manage')) return;
    refreshStream();
    poll = setInterval(refreshStream, 15000);
});
onUnmounted(() => clearInterval(poll));
const selected = shallowRef<ApprovalMapping | null>(null),
    mapping = ref<ApprovalMappingInput | null>(null),
    mappingId = ref(''),
    male = ref('男,男众'),
    female = ref('女,女众'),
    from = ref(''),
    to = ref(''),
    backfillId = ref('');
type FieldKey = 'dateRange' | 'startDate' | 'lastNight' | 'duration' | 'table';
const dateSource = computed(() => mapping.value && 'dateRange' in mapping.value.fields ? 'DATE_RANGE' : 'SEPARATE');
const fields = computed<ReadonlyArray<readonly [FieldKey, string]>>(() => dateSource.value === 'DATE_RANGE'
    ? [['dateRange', '住宿日期区间'], ['table', '住宿人员表']]
    : [['startDate', '住宿开始日期'], ['lastNight', '最后住宿的一晚'], ['duration', '审批住宿时长（可不映射）'], ['table', '住宿人员表']]);
const columns = [
        ['name', '姓名'],
        ['document', '证件（可不映射）'],
        ['gender', '性别'],
        ['phone', '电话（可不映射）'],
    ] as const;
const operation = useProtectedOperation(
    'approval-settings',
    async (body) => {
        const saved = ApprovalMappingResponseSchema.safeParse(body);
        if (saved.success) {
            edit(saved.data.mapping);
            await load();
            operation.success.value = '字段映射已保存，新处理采用此版本。';
            return;
        }
        const backfill = ApprovalBackfillResponseSchema.parse(body);
        backfillReader.value.value = backfill;
        backfillId.value = backfill.backfill.id;
        try {
            localStorage.setItem(`hms:approval-backfill:${session.session?.staff.id}`, backfillId.value);
        } catch {
            /* Receipt still contains the safe backfill ID. */
        }
        operation.success.value = '补漏任务已接收，请查询处理进度。';
    },
    { url: (key) => `/api/approvals/operations/${key}`, schema: ApprovalOperationReceiptSchema },
);
async function load() {
    await reader.load('/api/approval-mappings');
}
function edit(value: ApprovalMapping) {
    selected.value = value;
    mappingId.value = value.id;
    const rest: ApprovalMappingInput = {
        templateId: value.templateId,
        enabled: value.enabled,
        fields: value.fields,
        columns: value.columns,
        dateFormat: value.dateFormat,
        genderAliases: value.genderAliases,
        referrerSource: value.referrerSource,
        onBehalfSubjectName: value.onBehalfSubjectName ?? null,
        documentType: value.documentType,
    };
    mapping.value = structuredClone(rest);
    male.value = rest.genderAliases.male.join(',');
    female.value = rest.genderAliases.female.join(',');
}
function add() {
    selected.value = null;
    mappingId.value = crypto.randomUUID();
    mapping.value = {
        templateId: '',
        enabled: true,
        fields: {
            dateRange: { label: '' },
            table: { label: '住宿人员信息' },
        },
        columns: {
            name: { label: '姓名' },
            document: { label: '身份证号码' },
            gender: { label: '性别' },
            phone: { label: '电话号码' },
        },
        dateFormat: 'YYYY-MM-DD',
        genderAliases: { male: ['男', '男众'], female: ['女', '女众'] },
        referrerSource: 'ACTUAL_SUBMITTER',
        onBehalfSubjectName: null,
        documentType: 'CN_ID',
    };
    male.value = '男,男众';
    female.value = '女,女众';
}
function fieldSelector(key: FieldKey): ApprovalSelector | null {
    const value = mapping.value?.fields;
    return value && key in value ? (value as Record<string, ApprovalSelector | null>)[key] ?? null : null;
}
function setDateSource(source: string) {
    if (!mapping.value || source === dateSource.value) return;
    const table = mapping.value.fields.table;
    if (source === 'DATE_RANGE') mapping.value.fields = { dateRange: { label: '' }, table };
    else if (source === 'SEPARATE') mapping.value.fields = {
        startDate: { label: '住宿开始日期' },
        lastNight: { label: '住宿结束日期' },
        duration: { label: '住宿时长' },
        table,
    };
}
function selectorValue(value: ApprovalSelector | null) {
    return value?.key ?? value?.label ?? '';
}
function setSelector(group: 'fields' | 'columns', key: string, value: string, kind: 'key' | 'label') {
    const target = mapping.value?.[group];
    if (target && key in target) (target as Record<string, ApprovalSelector | null>)[key] = { [kind]: value };
}
async function save() {
    if (!mapping.value) return;
    try {
        const body = SaveApprovalMappingSchema.parse({
            expectedVersion: selected.value?.version ?? 0,
            mapping: {
                ...mapping.value,
                onBehalfSubjectName: selectorValue(mapping.value.onBehalfSubjectName ?? null) ? mapping.value.onBehalfSubjectName : null,
                fields: 'dateRange' in mapping.value.fields ? mapping.value.fields : {
                    ...mapping.value.fields,
                    duration: selectorValue(mapping.value.fields.duration) ? mapping.value.fields.duration : null,
                },
                columns: {
                    ...mapping.value.columns,
                    document: selectorValue(mapping.value.columns.document) ? mapping.value.columns.document : null,
                    phone: selectorValue(mapping.value.columns.phone) ? mapping.value.columns.phone : null,
                },
                genderAliases: {
                    male: male.value
                        .split(/[,，]/)
                        .map((value) => value.trim())
                        .filter(Boolean),
                    female: female.value
                        .split(/[,，]/)
                        .map((value) => value.trim())
                        .filter(Boolean),
                },
            },
        });
        await operation.run(`/api/approval-mappings/${mappingId.value}`, body, ApprovalMappingResponseSchema, 'PUT');
    } catch {
        operation.failure.value = new RequestFailure(
            'rejected',
            'VALIDATION_ERROR',
            '请填写模板编号和必需映射。每项只能使用字段编号或名称；男女别名不能重复。',
        );
    }
}
async function backfill() {
    try {
        const body = CreateApprovalBackfillSchema.parse({
            from: new Date(from.value).toISOString(),
            to: new Date(to.value).toISOString(),
        });
        await operation.run('/api/approval-backfills', body, ApprovalBackfillResponseSchema);
    } catch {
        operation.failure.value = new RequestFailure(
            'rejected',
            'VALIDATION_ERROR',
            '请选择有效补漏时间范围，每次不超过31天。',
        );
    }
}
async function progress() {
    if (backfillId.value) await backfillReader.load(`/api/approval-backfills/${backfillId.value}`);
}
onMounted(async () => {
    await load();
    try {
        const value = localStorage.getItem(`hms:approval-backfill:${session.session?.staff.id}`);
        if (value && /^[\da-f-]{36}$/i.test(value)) {
            backfillId.value = value;
            await progress();
        }
    } catch {
        /* No personal data is stored here. */
    }
});
</script>
<template>
    <section>
        <PageHeader title="审批映射与补漏">
            <template #actions><RouterLink to="/approvals">审批列表</RouterLink></template>
        </PageHeader>
        <section v-if="session.has('approval.mappings.manage')" class="inventory-panel" aria-label="钉钉审批连接">
            <h2>钉钉审批连接</h2>
            <p role="status">
                <template v-if="stream.failure.value">暂时无法读取连接状态</template>
                <template v-else-if="!connection">正在查询…</template>
                <template v-else-if="connection.state === 'CONNECTED'">已连接</template>
                <template v-else-if="connection.state === 'UNCONFIGURED'">未配置</template>
                <template v-else>连接失败，{{ connection.reason }}</template>
            </p>
            <p v-if="connection">最近收到事件（北京时间）{{ connection.lastEventAt ? eventTime.format(new Date(connection.lastEventAt)) : '暂无记录' }}</p>
            <el-button :loading="stream.loading.value" @click="refreshStream">刷新连接状态</el-button>
        </section>
        <ProtectedOperationNotice :operation="operation" /><OutcomeNotice
            v-if="reader.failure.value"
            :failure="reader.failure.value"
        />
        <section v-if="session.has('approval.mappings.manage')" class="inventory-panel">
            <h2>字段映射</h2>
            <p>字段编号优先用于稳定定位；使用名称时须准确且唯一。修改映射后，旧修正草稿须重新建立，不能套用旧版本。</p>
            <div class="form-actions approval-mapping-list">
                <el-button
                    v-for="item in reader.value.value?.mappings"
                    :key="item.id"
                    :disabled="operation.blocked.value"
                    @click="edit(item)"
                    >{{ item.templateId }} · v{{ item.version }}</el-button
                ><el-button :disabled="operation.blocked.value" @click="add">新增审批模板映射</el-button>
            </div>
            <fieldset v-if="mapping" :disabled="operation.blocked.value">
                <div class="reservation-fields">
                    <label>审批模板编号<input v-model="mapping.templateId" maxlength="200" /></label
                    ><label><input v-model="mapping.enabled" type="checkbox" />启用此住宿审批</label
                    ><label
                        >领卡人来源<select aria-label="领卡人来源" v-model="mapping.referrerSource">
                            <option value="ACTUAL_SUBMITTER">实际提交人</option>
                            <option value="ON_BEHALF_SUBJECT">代他提交的对象</option>
                        </select></label
                    ><label
                        >导入证件类型<select aria-label="导入证件类型" v-model="mapping.documentType">
                            <option value="CN_ID">身份证</option>
                            <option value="PASSPORT">护照</option>
                            <option value="HK_MACAO_PERMIT">港澳证件</option>
                            <option value="TAIWAN_PERMIT">台湾证件</option>
                        </select></label
                    >
                </div>
                <div v-if="mapping.referrerSource === 'ON_BEHALF_SUBJECT'" class="reservation-fields">
                    <label>被代提人姓名定位方式<select
                        aria-label="被代提人姓名定位方式"
                        :value="mapping.onBehalfSubjectName?.key !== undefined ? 'key' : 'label'"
                        @change="mapping.onBehalfSubjectName = { [($event.target as HTMLSelectElement).value]: selectorValue(mapping.onBehalfSubjectName ?? null) }"
                    ><option value="key">字段编号</option><option value="label">字段名称</option></select></label>
                    <label>被代提人姓名映射<input
                        :value="selectorValue(mapping.onBehalfSubjectName ?? null)" maxlength="200"
                        @input="mapping.onBehalfSubjectName = { [mapping.onBehalfSubjectName?.key !== undefined ? 'key' : 'label']: ($event.target as HTMLInputElement).value }"
                    /></label>
                    <p>请指定审批表中填写被代提人姓名的单行文本字段。未提供或无法唯一读取时，需人工核对领卡人；系统不会从部门或住宿名单猜选被代提人。登记时可改用入住人。</p>
                </div>
                <h3>审批字段</h3>
                <div class="reservation-fields">
                    <label>住宿日期来源<select aria-label="住宿日期来源" :value="dateSource" @change="setDateSource(($event.target as HTMLSelectElement).value)">
                        <option value="DATE_RANGE">同一日期区间控件</option>
                        <option value="SEPARATE">分开的字段</option>
                    </select></label>
                </div>
                <p>结束日期是最后住宿的一晚；离店日期为次日。时长只用于核对，不会改动日期。</p>
                <p v-if="dateSource === 'DATE_RANGE'">填写日期区间控件的编号或完整名称。系统读取其中的开始日期、结束日期及自动计算时长；时长缺失仍按日期解析并提醒核对。</p>
                <div v-for="[key, label] in fields" :key="key" class="reservation-fields">
                    <label
                        >{{ label }}定位方式<select
                            :aria-label="`${label}定位方式`"
                            :value="fieldSelector(key)?.key !== undefined ? 'key' : 'label'"
                            @change="
                                setSelector(
                                    'fields',
                                    key,
                                    selectorValue(fieldSelector(key)),
                                    ($event.target as HTMLSelectElement).value as 'key' | 'label',
                                )
                            "
                        >
                            <option value="key">字段编号</option>
                            <option value="label">字段名称</option>
                        </select></label
                    ><label
                        >{{ label }}映射<input
                            :value="selectorValue(fieldSelector(key))"
                            maxlength="200"
                            @input="
                                setSelector(
                                    'fields',
                                    key,
                                    ($event.target as HTMLInputElement).value,
                                    fieldSelector(key)?.key !== undefined ? 'key' : 'label',
                                )
                            "
                    /></label>
                </div>
                <h3>人员表列</h3>
                <div v-for="[key, label] in columns" :key="key" class="reservation-fields">
                    <label
                        >{{ label }}定位方式<select
                            :aria-label="`${label}定位方式`"
                            :value="mapping.columns[key]?.key !== undefined ? 'key' : 'label'"
                            @change="
                                setSelector(
                                    'columns',
                                    key,
                                    selectorValue(mapping.columns[key]),
                                    ($event.target as HTMLSelectElement).value as 'key' | 'label',
                                )
                            "
                        >
                            <option value="key">列编号</option>
                            <option value="label">列名称</option>
                        </select></label
                    ><label
                        >{{ label }}映射<input
                            :value="selectorValue(mapping.columns[key])"
                            maxlength="200"
                            @input="
                                setSelector(
                                    'columns',
                                    key,
                                    ($event.target as HTMLInputElement).value,
                                    mapping.columns[key]?.key !== undefined ? 'key' : 'label',
                                )
                            "
                    /></label>
                </div>
                <div class="reservation-fields">
                    <label>男众对应值（逗号分隔）<input v-model="male" /></label
                    ><label>女众对应值（逗号分隔）<input v-model="female" /></label>
                </div>
                <el-button type="primary" @click="save">保存字段映射</el-button>
            </fieldset>
        </section>
        <section v-if="session.has('approval.backfill.manage')" class="inventory-panel">
            <h2>手动补漏</h2>
            <p>选择审批来源的时间范围。重复审批仍关联同一条接入记录。</p>
            <fieldset :disabled="operation.blocked.value">
                <div class="reservation-fields">
                    <label>补漏开始时间<input v-model="from" type="datetime-local" /></label
                    ><label>补漏结束时间<input v-model="to" type="datetime-local" /></label>
                </div>
                <el-button @click="backfill">发起补漏</el-button>
            </fieldset>
            <OutcomeNotice v-if="backfillReader.failure.value" :failure="backfillReader.failure.value" />
            <section v-if="backfillReader.value.value" class="verification-note">
                <p>
                    补漏状态：{{
                        { PENDING: '排队中', RUNNING: '处理中', COMPLETED: '已完成', FAILED: '失败' }[
                            backfillReader.value.value.backfill.state
                        ]
                    }}
                </p>
                <p>
                    已扫描 {{ backfillReader.value.value.backfill.scanned }} 条 · 接收
                    {{ backfillReader.value.value.backfill.accepted }} 条
                </p>
                <p v-if="backfillReader.value.value.backfill.safeCode">
                    原因：{{ backfillReader.value.value.backfill.safeCode }}
                </p>
                <el-button :loading="backfillReader.loading.value" @click="progress">查询补漏进度</el-button>
            </section>
        </section>
    </section>
</template>

<style scoped>
.approval-mapping-list :deep(.el-button) {
    max-width: 100%;
    height: auto;
    min-height: 32px;
    margin-left: 0;
    white-space: normal;
}
.approval-mapping-list :deep(.el-button > span) {
    min-width: 0;
    overflow-wrap: anywhere;
}
</style>
