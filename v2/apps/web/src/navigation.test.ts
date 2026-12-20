import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { capabilitiesForRoles, type Role } from '@hms/contracts';
import { activeItem, itemsForGroup, mobileItems, NAV_GROUPS, visibleGroups } from './navigation';

function groupsFor(roles: Role[]) {
  const capabilities = capabilitiesForRoles(roles);
  return visibleGroups(capability => capabilities.includes(capability));
}

it('管理员的六组包含全部现有导航地址，管理子组保留指南顺序', () => {
  const groups = groupsFor(['ADMIN']);
  expect(groups.map(group => group.key)).toEqual(['today', 'stay', 'rooms', 'people', 'reports', 'admin']);
  expect(groups.flatMap(itemsForGroup).map(item => item.path)).toEqual([
    '/', '/reservations', '/approvals', '/key-cards', '/devices', '/rooms', '/tasks', '/people', '/blacklists', '/reports',
    '/inventory', '/team-categories', '/stay-settings', '/staff', '/accounts', '/wechat-bindings', '/notifications', '/notification-settings', '/approval-settings', '/people/settings', '/audit', '/operations',
    '/card-ledger/import',
  ]);
  expect(groups.flatMap(itemsForGroup)).toHaveLength(23);
  expect(groups.at(-1)?.subgroups?.map(subgroup => subgroup.label)).toEqual(['房源', '人员', '通知与审批', '系统', '更多']);
});

it('前台只有五组九个入口，保洁只有今日和房态保洁，无岗位只留今日', () => {
  const frontdesk = groupsFor(['FRONT_DESK']);
  expect(frontdesk.map(group => group.key)).toEqual(['today', 'stay', 'rooms', 'people', 'reports']);
  expect(frontdesk.flatMap(itemsForGroup).map(item => item.path)).toEqual(['/', '/reservations', '/approvals', '/key-cards', '/devices', '/rooms', '/tasks', '/people', '/reports']);
  const housekeeping = groupsFor(['HOUSEKEEPING']);
  expect(housekeeping.map(group => group.key)).toEqual(['today', 'rooms']);
  expect(housekeeping.flatMap(itemsForGroup).map(item => item.path)).toEqual(['/', '/rooms', '/tasks']);
  expect(groupsFor([]).flatMap(itemsForGroup).map(item => item.path)).toEqual(['/']);
});

it('导航只依当前能力筛选，空管理子组被移除且原始导航不被修改', () => {
  const original = structuredClone(NAV_GROUPS);
  const groups = visibleGroups(capability => capability === 'staff.read');
  expect(groups.map(group => group.key)).toEqual(['today', 'admin']);
  expect(groups.at(-1)?.subgroups).toEqual([{ label: '人员', items: [{ label: '员工与岗位', path: '/staff' }, { label: '账号管理', path: '/accounts' }] }]);
  expect(NAV_GROUPS).toEqual(original);
});

it('正式账号配置未启用时隐藏账号管理，配置启用仍要求 canVisit 能力', () => {
  const capabilities = capabilitiesForRoles(['ADMIN']);
  const unconfigured = visibleGroups(capability => capabilities.includes(capability), { accountsAvailable: false });
  expect(unconfigured.flatMap(itemsForGroup)).toHaveLength(22);
  expect(unconfigured.flatMap(itemsForGroup).map(item => item.path)).not.toContain('/accounts');
  expect(visibleGroups(capability => capability === 'staff.read', { accountsAvailable: false }).at(-1)?.subgroups)
    .toEqual([{ label: '人员', items: [{ label: '员工与岗位', path: '/staff' }] }]);
  expect(visibleGroups(() => false, { accountsAvailable: true }).flatMap(itemsForGroup).map(item => item.path)).toEqual(['/']);
});

it('每个入口均对应 router 的显式地址，包含已合并的账号管理且无重复地址', () => {
  const routerSource = readFileSync(new URL('./router.ts', import.meta.url), 'utf8');
  const routePaths = [...routerSource.matchAll(/\bpath:\s*'([^']+)'/g)].map(match => match[1]);
  const paths = NAV_GROUPS.flatMap(itemsForGroup).map(item => item.path);
  for (const path of paths) expect(routePaths, path).toContain(path);
  expect(new Set(paths).size).toBe(paths.length);
  expect(paths).toContain('/accounts');
});

it('详情页按最长完整路径段高亮，客档设置属于管理，跨前缀详情归属原入口', () => {
  for (const [path, entrance] of [
    ['/', '/'], ['/reservations/123', '/reservations'], ['/reservations/drafts/123', '/reservations'],
    ['/reservations/unregistered/drafts/123', '/reservations'], ['/tasks/123', '/tasks'],
    ['/people/settings', '/people/settings'], ['/people/123', '/people'], ['/people/new', '/people'],
    ['/blacklists/import/123', '/blacklists'], ['/inventory/import', '/inventory'], ['/audit/person/123', '/audit'],
    ['/device-commands/new', '/devices'], ['/device-commands/123', '/devices'],
    ['/device-move-preparations/123', '/devices'], ['/room-lock-checkout/123', '/key-cards'],
    ['/reports?from=2099-01-01', '/reports'],
  ] as const) expect(activeItem(path)?.path, path).toBe(entrance);
  for (const path of ['/unknown', '/peoples', '/tasks-other', '/device-commands-other', '/my']) expect(activeItem(path), path).toBeUndefined();
});

it('手机底栏依岗位排列，混合岗位优先管理员与前台，每个链接仍来自可见入口', () => {
  for (const [roles, labels] of [
    [['ADMIN'], ['今日', '住宿', '房态', '统计', '更多']],
    [['FRONT_DESK'], ['今日', '住宿', '房态', '客档', '更多']],
    [['HOUSEKEEPING'], ['今日', '任务', '房态']],
    [[], ['今日']],
    [['ADMIN', 'FRONT_DESK', 'HOUSEKEEPING'], ['今日', '住宿', '房态', '统计', '更多']],
    [['FRONT_DESK', 'HOUSEKEEPING'], ['今日', '住宿', '房态', '客档', '更多']],
  ] as [Role[], string[]][]) {
    const groups = groupsFor(roles);
    const tabs = mobileItems(groups, roles);
    expect(tabs.map(tab => tab.label), roles.join(',')).toEqual(labels);
    for (const tab of tabs) if (tab.kind === 'link') expect(groups.flatMap(itemsForGroup).map(item => item.path)).toContain(tab.path);
  }
  expect(mobileItems(groupsFor([]), ['ADMIN']).filter(tab => tab.kind === 'link').map(tab => tab.path)).toEqual(['/']);
});
