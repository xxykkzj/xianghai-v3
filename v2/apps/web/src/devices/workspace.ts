import { computed, getCurrentScope, onScopeDispose, shallowRef, watch } from 'vue';
import {
    BuildingsResponseSchema, StaffListResponseSchema, DesksResponseSchema, DevicesResponseSchema,
    DevicePairingsResponseSchema, DeviceResponseSchema, DeskResponseSchema, DevicePairingResponseSchema,
    CreateDevicePairingSchema, CreateDevicePairingResponseSchema, DeviceOperationReceiptSchema,
    RevokeDeviceSchema, RevokeDevicePairingSchema, type Device, type DeviceDesk,
} from '@hms/contracts';
import { useSession } from '../stores/session';
import { useLatestRead } from '../integrations/read';
import { useProtectedOperation } from '../reservations/operation';
import { RequestFailure, type Schema } from '../api';
import { prepareDesk, type DeskDraft } from './desk-form';
type Pairing = ReturnType<typeof DevicePairingResponseSchema.parse>['pairing'];
export function useDeviceWorkspace() {
    const session = useSession(), deskRead = useLatestRead(DesksResponseSchema), deviceRead = useLatestRead(DevicesResponseSchema),
        pairingRead = useLatestRead(DevicePairingsResponseSchema), buildingRead = useLatestRead(BuildingsResponseSchema), staffRead = useLatestRead(StaffListResponseSchema);
    const canManage = computed(() => session.has('devices.manage'));
    const pairingResult = shallowRef<ReturnType<typeof CreateDevicePairingResponseSchema.parse> | null>(null);
    const formFailure = shallowRef<RequestFailure | null>(null);
    const operation = useProtectedOperation('devices', async body => {
        const pairing = CreateDevicePairingResponseSchema.safeParse(body);
        if (pairing.success) pairingResult.value = pairing.data;
        else if (!DeskResponseSchema.safeParse(body).success && !DeviceResponseSchema.safeParse(body).success && !DevicePairingResponseSchema.safeParse(body).success)
            throw new Error('Invalid device receipt');
        operation.success.value = pairing.success ? '配对申请已确认。' : '设备管理操作已确认。';
        await load();
    }, { url: key => '/api/devices/operations/' + key, schema: DeviceOperationReceiptSchema });
    const reads = [deskRead, deviceRead, pairingRead, buildingRead, staffRead];
    const loading = computed(() => reads.some(read => read.loading.value));
    const readFailure = computed(() => reads.find(read => read.failure.value)?.failure.value ?? null);
    const failure = computed(() => formFailure.value ?? readFailure.value);
    async function load() {
        if (!session.has('devices.read')) return;
        const pending: Promise<unknown>[] = [deskRead.load('/api/desks'), deviceRead.load('/api/devices'), buildingRead.load('/api/buildings')];
        if (canManage.value) pending.push(pairingRead.load('/api/device-pairings'), staffRead.load('/api/staff'));
        await Promise.all(pending);
    }
    async function submit(url: string, input: () => unknown, schema: Schema<unknown>, method: 'POST' | 'PUT' = 'POST') {
        if (!canManage.value || operation.blocked.value) return;
        formFailure.value = null; pairingResult.value = null;
        try { await operation.run(url, input(), schema, method); }
        catch (error: unknown) { formFailure.value = error instanceof RequestFailure ? error : new RequestFailure('rejected', 'VALIDATION_ERROR', '请填写完整原因并核对所选桌位或设备，尚未提交。'); }
    }
    const saveDesk = (draft: DeskDraft, desk?: DeviceDesk) => submit(desk ? '/api/desks/' + desk.id : '/api/desks', () => prepareDesk(draft, desk?.version), DeskResponseSchema, desk ? 'PUT' : 'POST');
    const createPairing = (desk: DeviceDesk) => submit('/api/device-pairings', () => CreateDevicePairingSchema.parse({ deskId: desk.id, expectedDeskVersion: desk.version }), CreateDevicePairingResponseSchema);
    const revokeDevice = (device: Device, reason: string) => submit('/api/devices/' + device.id + '/revoke', () => RevokeDeviceSchema.parse({ expectedVersion: device.version, reason }), DeviceResponseSchema);
    const revokePairing = (pairing: Pairing, reason: string) => submit('/api/device-pairings/' + pairing.id + '/revoke', () => RevokeDevicePairingSchema.parse({ reason }), DevicePairingResponseSchema);
    function dismissPairing() { pairingResult.value = null; }
    watch(() => session.epoch, dismissPairing);
    if (getCurrentScope()) onScopeDispose(dismissPairing);
    return {
        canManage, loading, failure, readFailure, operation, pairingResult, load, saveDesk, createPairing, revokeDevice, revokePairing, dismissPairing,
        desks: computed(() => deskRead.value.value?.desks ?? []),
        devices: computed(() => deviceRead.value.value?.devices ?? []),
        pairings: computed(() => pairingRead.value.value?.pairings ?? []),
        buildings: computed(() => buildingRead.value.value?.buildings ?? []),
        staff: computed(() => staffRead.value.value?.staff ?? []),
        connectionUncertain: computed(() => !!deviceRead.failure.value),
    };
}
