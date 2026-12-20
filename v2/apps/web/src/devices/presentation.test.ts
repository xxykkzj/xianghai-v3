import { expect, it } from 'vitest';
import { DeviceSchema, CreateDevicePairingResponseSchema } from '@hms/contracts';
import { deviceConnectionText, pairingNotice, eligibleDeskStaff } from './presentation';
const device = DeviceSchema.parse({ id: '00000000-0000-4000-8000-000000000001', deskId: '00000000-0000-4000-8000-000000000002', version: 1, state: 'ACTIVE', programVersion: '2.0.0', lastSeenAt: '2026-10-03T00:00:00Z', online: true, adapterState: 'READY', createdAt: '2026-10-03T00:00:00Z', revokedAt: null });
it('DEV-04 设备已吊销或读取失败时，适配器READY不应显示桥接在线', () => {
    expect(deviceConnectionText(device, false)).toBe('桥接在线');
    expect(deviceConnectionText({ ...device, online: false }, false)).toBe('桥接离线');
    expect(deviceConnectionText({ ...device, state: 'REVOKED' }, false)).toBe('设备已吊销');
    expect(deviceConnectionText(device, true)).toBe('连接状态待重新核对');
});
it('DEV-02 首次配对码和只含安全元数据的回执有不同解释，文字本身不含配对码', () => {
    const body = CreateDevicePairingResponseSchema.parse({ pairing: { id: device.id, deskId: device.deskId, createdAt: device.createdAt, expiresAt: '2026-10-03T00:10:00Z', state: 'ACTIVE' }, code: 'A'.repeat(43), codeAvailable: true });
    expect(pairingNotice(body)).toContain('仅本次显示');
    expect(pairingNotice(body)).not.toContain(body.code!);
    expect(pairingNotice({ ...body, code: null, codeAvailable: false })).toContain('无法再次显示');
    expect(pairingNotice({ ...body, code: null, codeAvailable: false })).toContain('撤销');
});
it('DEV-05 桌位可选员工限定启用的前台或管理员，保洁和无岗位不作为候选', () => {
    const base = { id: device.id, name: '合成员工', enabled: true };
    expect(eligibleDeskStaff({ ...base, roles: ['ADMIN'] })).toBe(true);
    expect(eligibleDeskStaff({ ...base, roles: ['FRONT_DESK'] })).toBe(true);
    expect(eligibleDeskStaff({ ...base, roles: ['HOUSEKEEPING'] })).toBe(false);
    expect(eligibleDeskStaff({ ...base, roles: [] })).toBe(false);
    expect(eligibleDeskStaff({ ...base, roles: ['ADMIN'], enabled: false })).toBe(false);
});
