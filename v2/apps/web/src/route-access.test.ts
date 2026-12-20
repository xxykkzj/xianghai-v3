import { expect, it } from 'vitest';
import { capabilitiesForRoles } from '@hms/contracts';
import { canVisit } from './route-access';
it('IAM-02 IAM-04 开着的敏感页面在降级后也受同一能力约束，无岗位只能回工作台', () => {
    const pending = capabilitiesForRoles([]),
        frontdesk = capabilitiesForRoles(['FRONT_DESK']);
    for (const path of [
        '/approvals/00000000-0000-4000-8000-000000000001',
        '/approval-settings',
        '/notifications',
        '/notification-settings',
        '/reservations',
        '/staff',
        '/tasks',
        '/rooms',
        '/reports',
        '/devices',
    ])
        expect(
            canVisit(path, (cap) => pending.includes(cap)),
            path,
        ).toBe(false);
    expect(canVisit('/', (cap) => pending.includes(cap))).toBe(true);
    expect(canVisit('/reports', (cap) => frontdesk.includes(cap))).toBe(true);
    expect(canVisit('/approvals', (cap) => frontdesk.includes(cap))).toBe(true);
    expect(canVisit('/notification-settings', (cap) => frontdesk.includes(cap))).toBe(false);
});

it('DEV-02 DEV-05 设备页只允许前台和管理员，保洁不能进入', () => {
    for (const role of ['ADMIN', 'FRONT_DESK', 'HOUSEKEEPING'] as const) {
        const caps = capabilitiesForRoles([role]);
        expect(canVisit('/devices', cap => caps.includes(cap))).toBe(role !== 'HOUSEKEEPING');
    }
});

it('DEV-03 KEY-04 命令创建与结果页只允许具备命令权限的岗位', () => {
    for (const path of ['/device-commands/new', '/device-commands/00000000-0000-4000-8000-000000000001']) {
        for (const role of ['ADMIN', 'FRONT_DESK', 'HOUSEKEEPING'] as const) {
            const caps = capabilitiesForRoles([role]);
            expect(canVisit(path, cap => caps.includes(cap)), path + ':' + role).toBe(role !== 'HOUSEKEEPING');
        }
        expect(canVisit(path, () => false)).toBe(false);
    }
});

it('KEY-09 整房门锁核对入口与房卡记录使用相同读权限', () => {
    const path = '/room-lock-checkout/00000000-0000-4000-8000-000000000001';
    for (const role of ['ADMIN', 'FRONT_DESK', 'HOUSEKEEPING'] as const) {
        const caps = capabilitiesForRoles([role]);
        expect(canVisit(path, cap => caps.includes(cap)), role).toBe(role !== 'HOUSEKEEPING');
    }
    expect(canVisit(path, () => false)).toBe(false);
});
it('KEY-08 设备换房准备和回执页同时要求住宿办理与设备命令权限',()=>{
 for(const path of ['/device-move-preparations/new','/device-move-preparations/00000000-0000-4000-8000-000000000001']){
  expect(canVisit(path,()=>false)).toBe(false);
  expect(canVisit(path,cap=>cap==='devices.commands')).toBe(false);
  expect(canVisit(path,cap=>cap==='reservations.manage')).toBe(false);
  expect(canVisit(path,cap=>['devices.commands','reservations.manage'].includes(cap))).toBe(true);
 }
});
it('PPL-01 PPL-04 IDC-03 客档与管理入口按当前能力分开，保洁均不可进入',()=>{
 for(const role of ['ADMIN','FRONT_DESK','HOUSEKEEPING'] as const){const caps=capabilitiesForRoles([role]);for(const path of ['/people','/people/new','/people/00000000-0000-4000-8000-000000000001'])expect(canVisit(path,cap=>caps.includes(cap)),path+role).toBe(role!=='HOUSEKEEPING');for(const path of ['/people/settings','/blacklists','/blacklists/import'])expect(canVisit(path,cap=>caps.includes(cap)),path+role).toBe(role==='ADMIN');}
});

it('OPS-01 OPS-04 audit and operations pages require current audit capability', () => {
 for (const role of ['ADMIN', 'FRONT_DESK', 'HOUSEKEEPING'] as const) {
  const caps = capabilitiesForRoles([role]);
  for (const path of ['/audit', '/audit/person/00000000-0000-4000-8000-000000000001', '/operations']) expect(canVisit(path, cap => caps.includes(cap))).toBe(role === 'ADMIN');
 }
});
