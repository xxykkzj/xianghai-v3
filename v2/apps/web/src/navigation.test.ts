import { frontPages, managementPages } from '../e2e/fixtures/work-pages';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { capabilitiesForRoles, type Role } from '@hms/contracts';
import { activeItem, itemsForGroup, mobileItems, NAV_GROUPS, visibleGroups } from './navigation';

function groupsFor(roles: Role[], accountsAvailable = true) {
  const capabilities = capabilitiesForRoles(roles);
  return visibleGroups(capability => capabilities.includes(capability), { accountsAvailable });
}

it('桌面和手机共用依当前岗位可见的一级入口，混合岗位保留前台或管理员工作区', () => {
  const main = ['房卡汇总', '入住历史', '房态与清扫', '更多'];
  const cases: [Role[], string[], string[]][] = [
    [['ADMIN'], main, ['/', '/history', '/rooms']],
    [['FRONT_DESK'], main, ['/', '/history', '/rooms']],
    [['HOUSEKEEPING', 'FRONT_DESK'], main, ['/', '/history', '/rooms']],
    [['HOUSEKEEPING', 'ADMIN'], main, ['/', '/history', '/rooms']],
    [['HOUSEKEEPING'], ['我的任务', '房态与清扫'], ['/', '/rooms']],
    [[], ['今日'], ['/']],
  ];
  for (const [roles, labels, paths] of cases) {
    const groups = groupsFor(roles);
    expect(groups.map(group => group.label), roles.join(',')).toEqual(labels);
    const tabs = mobileItems(groups);
    expect(tabs.map(tab => tab.label)).toEqual(labels);
    expect(tabs.flatMap(tab => tab.kind === 'link' ? [tab.path] : [])).toEqual(paths);
  }
  expect(groupsFor(['HOUSEKEEPING']).flatMap(itemsForGroup).map(item => item.path)).toEqual(['/', '/rooms', '/tasks']);
  expect(groupsFor(['FRONT_DESK']).find(group => group.key === 'more')?.subgroups?.map(group => group.label)).toEqual(['业务']);
});

it('按权限筛选更多及账号管理，空分组移除且原始导航不被修改', () => {
  const original = structuredClone(NAV_GROUPS);
  const staffOnly = (capability: string) => capability === 'staff.read';
  const groups = visibleGroups(staffOnly);
  expect(groups.map(group => group.key)).toEqual(['home', 'more']);
  expect(groups.at(-1)?.subgroups).toEqual([{ label: '人员', items: [
    { label: '员工与岗位', path: '/staff' }, { label: '账号管理', path: '/accounts' },
  ] }]);
  expect(visibleGroups(staffOnly, { accountsAvailable: false }).at(-1)?.subgroups).toEqual([
    { label: '人员', items: [{ label: '员工与岗位', path: '/staff' }] },
  ]);
  for (const role of ['ADMIN', 'FRONT_DESK'] as const) {
    expect(groupsFor([role]).flatMap(itemsForGroup).some(item => item.path === '/accounts')).toBe(role === 'ADMIN');
    expect(groupsFor([role], false).flatMap(itemsForGroup).some(item => item.path === '/accounts')).toBe(false);
  }
  expect(NAV_GROUPS).toEqual(original);
});

const detailOwners = [
  ['/audit/:entityType/:entityId', '/audit'],
  ['/blacklists/import/:id?', '/blacklists'],
  ['/people/new', '/people'],
  ['/people/:id', '/people'],
  ['/device-commands/new', '/devices'],
  ['/device-commands/:id', '/devices'],
  ['/room-lock-checkout/:roomId', '/key-cards'],
  ['/approvals/:id', '/approvals'],
  ['/reservations/unregistered/drafts/:draftId', '/reservations'],
  ['/inventory/import', '/inventory'],
  ['/reservations/drafts/:draftId', '/reservations'],
  ['/reservations/:id', '/reservations'],
  ['/tasks/:id', '/tasks'],
] as const;

it('所有路由都有唯一入口归属或明确排除，详情不单列为菜单链接', () => {
  const routerSource = readFileSync(new URL('./router.ts', import.meta.url), 'utf8');
  const routes = [...routerSource.matchAll(/\bpath:\s*'([^']+)'/g)].map(match => match[1]);
  const entrances = NAV_GROUPS.flatMap(itemsForGroup).map(item => item.path);
  const excluded = ['/login', '/auth/dingtalk/callback', '/my', '/forbidden', '/:pathMatch(.*)*'];
  const mapped = [...entrances, ...detailOwners.map(([path]) => path), ...excluded];
  expect(new Set(mapped).size).toBe(mapped.length);
  expect([...routes].sort()).toEqual(mapped.sort());
  for (const path of entrances) expect(activeItem(path)?.path, path).toBe(path);
  for (const [pattern, entrance] of detailOwners) {
    const sample = pattern.replace(/:\w+\??/g, 'example');
    expect(activeItem(sample)?.path, sample).toBe(entrance);
  }
  for (const path of excluded) expect(activeItem(path), path).toBeUndefined();
});

it('最长路径段优先，忽略查询、哈希和尾斜杠，避免近似地址误高亮', () => {
  expect(activeItem('/People/Settings/?view=all#details')?.path).toBe('/people/settings');
  expect(activeItem('/people/settings-extra')?.path).toBe('/people');
  expect(activeItem('/blacklists/import')?.path).toBe('/blacklists');
  for (const path of ['/unknown', '/peoples', '/tasks-other', '/device-commands-other']) {
    expect(activeItem(path), path).toBeUndefined();
  }
});

it('详情归属不暴露无权访问的入口，保洁仍可从任务详情找到清扫入口', () => {
  const housekeeping = groupsFor(['HOUSEKEEPING']).flatMap(itemsForGroup).map(item => item.path);
  for (const path of ['/reservations/example', '/people/example', '/room-lock-checkout/example', '/history']) {
    expect(housekeeping, path).not.toContain(activeItem(path)?.path);
  }
  expect(housekeeping).toContain(activeItem('/tasks/example')?.path);
});

it('IAM-02 静态工作页验收清单覆盖当前原始路由', () => {
    const source = readFileSync(new URL('./router.ts', import.meta.url), 'utf8');
    const omitted = new Set(['/', '/login', '/auth/dingtalk/callback', '/forbidden', '/:pathMatch(.*)*']);
    const paths = [...source.matchAll(/\{ path: '([^']+)'/gu)]
        .map(match => match[1]!)
        .map(path => path.replace(/\/:id\?$/u, ''))
        .filter(path => !omitted.has(path) && !path.includes(':'));
    expect(paths.sort()).toEqual([
        ...frontPages.map(page => page[0]), ...managementPages.map(page => page[0]),
        '/my', '/accounts',
    ].sort());
});
