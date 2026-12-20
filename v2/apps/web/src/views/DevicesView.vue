<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { Device, DeviceDesk, DevicePairingResponseSchema } from '@hms/contracts';
import { useDeviceWorkspace } from '../devices/workspace';
import { useSession } from '../stores/session';
import { pairingLabels, pairingNotice } from '../devices/presentation';
import type { DeskDraft } from '../devices/desk-form';
import { displayInstant } from '../stays/time';
import DeskEditor from '../components/devices/DeskEditor.vue';
import DeviceStatus from '../components/devices/DeviceStatus.vue';
import OutcomeNotice from '../components/OutcomeNotice.vue';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
type Pairing = ReturnType<typeof DevicePairingResponseSchema.parse>['pairing'];
const model = useDeviceWorkspace();
const session = useSession();
const { canManage, loading, failure, operation, desks, devices, pairings, buildings, staff, pairingResult, connectionUncertain } = model;
const editor = shallowRef<{ desk: DeviceDesk | null } | null>(null);
const revocation = shallowRef<{ kind: 'DEVICE'; device: Device } | { kind: 'PAIRING'; pairing: Pairing } | null>(null);
const reason = ref(''), now = ref(Date.now());
const disabled = computed(() => operation.blocked.value || loading.value || !!model.readFailure.value);
const pairingExpired = computed(() => pairingResult.value !== null && Date.parse(pairingResult.value.pairing.expiresAt) <= now.value);
const buildingName = (id: string) => buildings.value.find(item => item.id === id)?.name ?? '楼栋名称不可用（' + id + '）';
const staffName = (id: string) => staff.value.find(item => item.id === id)?.name ?? '员工姓名不可用（' + id + '）';
const deskName = (id: string) => desks.value.find(item => item.id === id)?.name ?? '桌位名称不可用（' + id + '）';
function pairState(pairing: Pairing) { return pairing.state === 'ACTIVE' && Date.parse(pairing.expiresAt) <= now.value ? '已过期' : pairingLabels[pairing.state]; }
async function save(draft: DeskDraft) { await model.saveDesk(draft, editor.value?.desk ?? undefined); }
function openRevocation(value: NonNullable<typeof revocation.value>) { revocation.value = value; reason.value = ''; }
async function revoke() {
    const value = revocation.value;
    if (!value) return;
    if (value.kind === 'DEVICE') await model.revokeDevice(value.device, reason.value);
    else await model.revokePairing(value.pairing, reason.value);
}
watch(operation.success, value => { if (value) { editor.value = null; revocation.value = null; reason.value = ''; } });
let refreshTimer: number | undefined, clockTimer: number | undefined;
function refreshVisible() { if (document.visibilityState === 'visible' && !loading.value) void model.load(); }
onMounted(() => {
    void model.load();
    refreshTimer = window.setInterval(refreshVisible, 15000);
    clockTimer = window.setInterval(() => { now.value = Date.now(); }, 1000);
    document.addEventListener('visibilitychange', refreshVisible);
});
onBeforeUnmount(() => {
    window.clearInterval(refreshTimer); window.clearInterval(clockTimer);
    document.removeEventListener('visibilitychange', refreshVisible);
});
</script>
<template>
<section class="devices-page">
    <PageHeader title="设备与桌位" :description="canManage ? '按楼栋和员工分配桌位，并在前台电脑完成配对。' : '核对获配桌位的桥接连接和门锁适配器状态。'" :help="canManage ? '按楼栋和员工分配桌位，在对应前台电脑完成配对。' : '这里显示您获配桌位的桥接连接和门锁适配器状态。需要调整桌位时请联系管理员。'"><template #actions><div class="form-actions">
        <el-button :loading="loading" @click="model.load">刷新设备状态</el-button>
        <el-button v-if="canManage" type="primary" :disabled="disabled" @click="editor = { desk: null }">新增桌位</el-button>
    </div></template></PageHeader>

    <p class="muted">可见页面每 15 秒刷新状态。桥接在线与门锁适配器状态分开显示；一次操作是否完成，请以该操作的确认结果为准。</p>
    <ProtectedOperationNotice :operation="operation" /><OutcomeNotice v-if="failure" :failure="failure" />
    <DeskEditor v-if="canManage && editor" :key="editor.desk?.id ?? 'new'" :desk="editor.desk" :buildings="buildings" :staff="staff" :disabled="operation.blocked.value || loading" @save="save" @cancel="editor = null" />
    <section v-if="canManage && revocation" class="inventory-panel device-revocation">
        <h2>{{ revocation.kind === 'DEVICE' ? '吊销设备' : '撤销配对申请' }}</h2>
        <p v-if="revocation.kind === 'DEVICE'">桌位 {{ deskName(revocation.device.deskId) }} 的此设备凭据将失效；后续使用需要重新配对。已发实体卡不会因此失效。</p>
        <p v-else>此配对申请将不能再用于连接桥接程序；已经完成配对的设备请在设备记录中吊销。</p>
        <label>处理原因<textarea v-model="reason" maxlength="500" rows="3" :disabled="operation.blocked.value" /></label>
        <div class="form-actions"><el-button type="primary" :disabled="operation.blocked.value || !reason.trim()" @click="revoke">{{ revocation.kind === 'DEVICE' ? '确认吊销设备' : '确认撤销配对申请' }}</el-button><el-button :disabled="operation.blocked.value" @click="revocation = null">取消处理</el-button></div>
    </section>
    <section v-if="canManage && pairingResult" class="inventory-panel pairing-result" data-testid="pairing-result">
        <div class="roster-heading"><h2>桌位配对 · {{ deskName(pairingResult.pairing.deskId) }}</h2><el-button @click="model.dismissPairing">关闭配对信息</el-button></div>
        <p v-if="pairingExpired" class="verification-note">此申请已到期。请刷新配对状态，核对后重新生成。</p>
        <template v-else><p>{{ pairingNotice(pairingResult) }}</p><p v-if="pairingResult.codeAvailable" class="pairing-code" data-testid="pairing-code">{{ pairingResult.code }}</p></template>
        <p>有效至 {{ displayInstant(pairingResult.pairing.expiresAt) }}</p>
        <p class="muted">配对码用于连接该桌位的桥接程序。请勿放入工作备注、截图或日志。</p>
        <el-button v-if="pairingResult.pairing.state === 'ACTIVE' && !pairingExpired" :disabled="disabled" @click="openRevocation({ kind: 'PAIRING', pairing: pairingResult.pairing })">撤销这条配对申请</el-button>
    </section>
    <p v-if="!loading && !failure && !desks.length" class="verification-note">{{ canManage ? '还没有桌位，请先新增桌位。' : '您尚未获配可用桌位，请联系管理员。' }}</p>
    <div class="device-desk-grid">
        <article v-for="desk in desks" :key="desk.id" class="inventory-panel device-desk" :data-testid="'desk-' + desk.id">
            <div class="roster-heading"><h2>{{ desk.name }}</h2><span>{{ desk.active ? '桌位启用' : '桌位停用' }}</span></div>
            <p>可用楼栋：{{ desk.buildingIds.map(buildingName).join('、') }}</p>
            <p v-if="canManage">使用员工：{{ desk.staffIds.length ? desk.staffIds.map(staffName).join('、') : '暂未分配' }}</p>
            <div v-if="canManage" class="form-actions">
                <el-button :disabled="disabled" @click="editor = { desk }">编辑桌位</el-button>
                <el-button v-if="desk.active && !devices.some(device => device.deskId === desk.id && device.state === 'ACTIVE')" :disabled="disabled" @click="model.createPairing(desk)">生成一次性配对码</el-button>
            </div>
            <RouterLink v-if="session.has('devices.commands') && desk.active && desk.staffIds.includes(session.session?.staff.id ?? '')" :to="{ path:'/device-commands/new',query:{kind:'READ',deskId:desk.id} }" class="text-link">读取此桌位的房卡</RouterLink>
            <p v-if="!devices.some(device => device.deskId === desk.id)" class="muted">尚无已配对设备。</p>
            <section v-for="device in devices.filter(item => item.deskId === desk.id)" :key="device.id" class="device-record" :data-testid="'device-' + device.id">
                <h3>桥接设备</h3><DeviceStatus :device="device" :uncertain="connectionUncertain" />
                <details><summary>设备核对编号</summary><p class="identifier">{{ device.id }}</p></details>
                <el-button v-if="canManage && device.state === 'ACTIVE'" :disabled="disabled" @click="openRevocation({ kind: 'DEVICE', device })">吊销此设备</el-button>
            </section>
        </article>
    </div>
    <section v-if="canManage" class="inventory-panel pairing-list" data-testid="device-pairings">
        <h2>配对申请记录</h2><p class="muted">这里只保留状态与有效期，不显示历史配对码。</p>
        <p v-if="!pairings.length && !loading">暂无配对申请。</p>
        <article v-for="pairing in pairings" :key="pairing.id" class="device-record" :data-testid="'pairing-' + pairing.id">
            <div class="roster-heading"><h3>{{ deskName(pairing.deskId) }}</h3><span>{{ pairState(pairing) }}</span></div>
            <p>创建于 {{ displayInstant(pairing.createdAt) }} · 有效至 {{ displayInstant(pairing.expiresAt) }}</p>
            <el-button v-if="pairState(pairing) === '待配对'" :disabled="disabled" @click="openRevocation({ kind: 'PAIRING', pairing })">撤销配对申请</el-button>
        </article>
    </section>
</section>
</template>
<style scoped>
.devices-page, .device-desk, .device-record { min-width: 0; }
.device-desk-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr)); gap: 1rem; margin: 1rem 0; }
.device-record { border-top: 1px solid var(--line, #ddd); padding: .8rem 0; margin-top: 1rem; }
h2, h3, p, label { overflow-wrap: anywhere; }
.device-revocation label { display: flex; flex-direction: column; gap: .5rem; margin-bottom: 1rem; }
textarea { width: 100%; box-sizing: border-box; }
.pairing-code { font-family: monospace; font-size: 1.2rem; letter-spacing: .03em; padding: 1rem; border: 1px solid var(--line, #ddd); user-select: all; }
</style>
