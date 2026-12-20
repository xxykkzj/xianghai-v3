import { capabilitiesForRoles, type Device, type CreateDevicePairingResponseSchema, type StaffSummary } from '@hms/contracts';
export function deviceConnectionText(device: Device, uncertain: boolean): string {
    if (device.state === 'REVOKED') return '设备已吊销';
    if (uncertain) return '连接状态待重新核对';
    return device.online ? '桥接在线' : '桥接离线';
}
export const adapterLabels: Record<Device['adapterState'], string> = { READY: '可用', OFFLINE: '离线', ERROR: '异常', UNKNOWN: '待确认' };
export const pairingLabels = { ACTIVE: '待配对', CONSUMED: '已使用', REVOKED: '已撤销', EXPIRED: '已过期' };
export function pairingNotice(result: ReturnType<typeof CreateDevicePairingResponseSchema.parse>): string {
    return result.codeAvailable
        ? '配对码仅本次显示，请在对应前台电脑的桥接程序中使用。关闭或刷新页面后无法再次查看。'
        : '原配对申请已确认，配对码无法再次显示。若尚未完成配对，请先撤销这条申请，再生成新的配对码。';
}
export function eligibleDeskStaff(staff: StaffSummary): boolean {
    return staff.enabled && capabilitiesForRoles(staff.roles).includes('devices.commands');
}
