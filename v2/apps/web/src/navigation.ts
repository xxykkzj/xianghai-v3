import type { Capability } from '@hms/contracts';
import { canVisit, routePath } from './route-access';

export type NavGroupKey = 'ledger' | 'history' | 'rooms' | 'more' | 'home';
export interface NavItem { label: string; path: string }
export interface NavGroup {
  key: NavGroupKey;
  label: string;
  items: NavItem[];
  subgroups?: { label: string; items: NavItem[] }[];
}

export const NAV_GROUPS: NavGroup[] = [
  { key: 'ledger', label: '房卡汇总', items: [
    { label: '房卡汇总', path: '/' },
    { label: '房卡清单', path: '/key-cards' },
  ] },
  { key: 'history', label: '入住历史', items: [{ label: '入住历史', path: '/history' }] },
  { key: 'rooms', label: '房态与清扫', items: [
    { label: '房态', path: '/rooms' },
    { label: '清扫与维修', path: '/tasks' },
  ] },
  { key: 'more', label: '更多', items: [], subgroups: [
    { label: '业务', items: [
      { label: '预订与分房', path: '/reservations' },
      { label: '住宿审批', path: '/approvals' },
      { label: '客档', path: '/people' },
      { label: '住宿统计', path: '/reports' },
      { label: '设备与桌位', path: '/devices' },
    ] },
    { label: '房源与管理', items: [
      { label: '房源维护', path: '/inventory' },
      { label: '团队类别', path: '/team-categories' },
      { label: '房卡失效时间', path: '/stay-settings' },
      { label: '导入旧房卡汇总', path: '/card-ledger/import' },
    ] },
    { label: '人员', items: [
      { label: '员工与岗位', path: '/staff' },
      { label: '账号管理', path: '/accounts' },
      { label: '微信绑定', path: '/wechat-bindings' },
      { label: '黑名单', path: '/blacklists' },
      { label: '客档设置', path: '/people/settings' },
    ] },
    { label: '通知与审批', items: [
      { label: '通知中心', path: '/notifications' },
      { label: '通知设置', path: '/notification-settings' },
      { label: '审批设置', path: '/approval-settings' },
    ] },
    { label: '系统', items: [
      { label: '操作审计', path: '/audit' },
      { label: '运行与恢复', path: '/operations' },
    ] },
  ] },
];

export function itemsForGroup(group: NavGroup): NavItem[] {
  return [...group.items, ...(group.subgroups ?? []).flatMap(subgroup => subgroup.items)];
}

export function visibleGroups(has: (capability: Capability) => boolean, options: { accountsAvailable?: boolean } = {}): NavGroup[] {
  const visible = (item: NavItem) => canVisit(item.path, has) && (item.path !== '/accounts' || options.accountsAvailable !== false);
  const groups = NAV_GROUPS.map(group => ({
    ...group,
    items: group.items.filter(visible),
    ...(group.subgroups ? {
      subgroups: group.subgroups.map(subgroup => ({
        ...subgroup,
        items: subgroup.items.filter(visible),
      })).filter(subgroup => subgroup.items.length > 0),
    } : {}),
  })).filter(group => itemsForGroup(group).length > 0);
  // The root address serves a different workspace when the user cannot read the ledger.
  if (!has('reservations.read')) {
    const label = has('tasks.read') ? '我的任务' : '今日';
    groups[0] = { key: 'home', label, items: [{ label, path: '/' }] };
  }
  return groups;
}

const DETAIL_ENTRANCES = [
  { prefix: '/device-commands', path: '/devices' },
  { prefix: '/room-lock-checkout', path: '/key-cards' },
];

function matchesPath(path: string, prefix: string): boolean {
  return path === prefix || (prefix !== '/' && path.startsWith(`${prefix}/`));
}

export function activeItem(path: string): NavItem | undefined {
  const pathname = routePath(path);
  const items = NAV_GROUPS.flatMap(itemsForGroup);
  const direct = items.filter(item => matchesPath(pathname, item.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (direct) return direct;
  const entrance = DETAIL_ENTRANCES.find(item => matchesPath(pathname, item.prefix));
  return entrance ? items.find(item => item.path === entrance.path) : undefined;
}

export type PrimaryNavItem =
  | { kind: 'link'; key: NavGroupKey; label: string; path: string }
  | { kind: 'more'; key: 'more'; label: string };

export function mobileItems(groups: NavGroup[]): PrimaryNavItem[] {
  return groups.flatMap<PrimaryNavItem>(group => {
    if (group.key === 'more') return [{ kind: 'more', key: group.key, label: group.label }];
    const item = group.items[0];
    return item ? [{ kind: 'link', key: group.key, label: group.label, path: item.path }] : [];
  });
}
