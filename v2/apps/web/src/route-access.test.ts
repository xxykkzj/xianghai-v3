import { expect, it } from 'vitest';
import { capabilitiesForRoles } from '@hms/contracts';
import { accountReturnPath, canVisit } from './route-access';

it('IAM-02 管理员可访问我的账号，改完密码只返回有权访问的站内页面', () => {
    const caps = capabilitiesForRoles(['ADMIN']);
    const has = (capability: (typeof caps)[number]) => caps.includes(capability);
    expect(canVisit('/my', has)).toBe(true);
    expect(accountReturnPath('/history?q=synthetic#results', has)).toBe('/history?q=synthetic#results');
    expect(accountReturnPath('/history', () => false)).toBe('/');
    for (const path of ['/My/?returnTo=/', '/login', '/auth/dingtalk/callback', '//outside.invalid/', '/rooms/..//outside.invalid', '/\\outside.invalid', 'https://outside.invalid/']) {
        expect(accountReturnPath(path, has)).toBe('/');
    }
});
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
it('PPL-01 PPL-04 IDC-03 客档与管理入口按当前能力分开，保洁均不可进入',()=>{
 for(const role of ['ADMIN','FRONT_DESK','HOUSEKEEPING'] as const){const caps=capabilitiesForRoles([role]);for(const path of ['/people','/people/new','/people/00000000-0000-4000-8000-000000000001'])expect(canVisit(path,cap=>caps.includes(cap)),path+role).toBe(role!=='HOUSEKEEPING');for(const path of ['/people/settings','/blacklists','/blacklists/import'])expect(canVisit(path,cap=>caps.includes(cap)),path+role).toBe(role==='ADMIN');}
});

it('OPS-01 OPS-04 audit and operations pages require current audit capability', () => {
 for (const role of ['ADMIN', 'FRONT_DESK', 'HOUSEKEEPING'] as const) {
  const caps = capabilitiesForRoles([role]);
  for (const path of ['/audit', '/audit/person/00000000-0000-4000-8000-000000000001', '/operations']) expect(canVisit(path, cap => caps.includes(cap))).toBe(role === 'ADMIN');
 }
});

it('LED-05 入住历史和房卡地址按当前能力控制，允许岗位继续访问根工作区', () => {
    for (const roles of [
        ['ADMIN'], ['FRONT_DESK'], ['HOUSEKEEPING'], ['HOUSEKEEPING', 'FRONT_DESK'], [],
    ] as const) {
        const caps = capabilitiesForRoles([...roles]);
        const has = (capability: (typeof caps)[number]) => caps.includes(capability);
        const desk = caps.includes('reservations.read');
        for (const path of ['/history', '/History/?q=synthetic#results', '/key-cards/', '/reservations/example', '/people/example']) {
            expect(canVisit(path, has), path + roles.join(',')).toBe(desk);
        }
        expect(canVisit('/card-ledger/import/', has)).toBe(caps.includes('inventory.manage'));
        expect(canVisit('/', has)).toBe(true);
    }
    expect(canVisit('/history', capability => capability === 'people.read')).toBe(false);
    expect(canVisit('/history', capability => capability === 'reservations.read')).toBe(false);
    expect(canVisit('/tasks/example', capability => capability === 'tasks.read')).toBe(true);
});
