import type { Capability, Role } from '@hms/contracts';
import { canVisit } from './route-access';

export type NavGroupKey = 'today' | 'stay' | 'rooms' | 'people' | 'reports' | 'admin';
export interface NavItem { label: string; path: string; mobile?: boolean }
export interface NavGroup {
  key: NavGroupKey;
  label: string;
  items: NavItem[];
  subgroups?: { label: string; items: NavItem[] }[];
}

export const NAV_GROUPS: NavGroup[] = [
  { key: 'today', label: '今日', items: [{ label: '今日', path: '/' }] },
  { key: 'stay', label: '住宿', items: [
    { label: '预订与分房', path: '/reservations' },
    { label: '住宿审批', path: '/approvals' },
    { label: '房卡清单', path: '/key-cards' },
    { label: '设备与桌位', path: '/devices' },
  ] },
  { key: 'rooms', label: '房态与保洁', items: [
    { label: '房态', path: '/rooms' },
    { label: '清扫与维修', path: '/tasks' },
  ] },
  { key: 'people', label: '客档', items: [
    { label: '客档', path: '/people' },
    { label: '黑名单', path: '/blacklists' },
  ] },
  { key: 'reports', label: '统计', items: [{ label: '住宿统计', path: '/reports' }] },
  { key: 'admin', label: '管理', items: [], subgroups: [
    { label: '房源', items: [
      { label: '房源维护', path: '/inventory' },
      { label: '团队类别', path: '/team-categories' },
      { label: '住宿规则', path: '/stay-settings' },
    ] },
    { label: '人员', items: [
      { label: '员工与岗位', path: '/staff' },
      { label: '账号管理', path: '/accounts' },
      { label: '微信绑定', path: '/wechat-bindings' },
    ] },
    { label: '通知与审批', items: [
      { label: '通知中心', path: '/notifications' },
      { label: '通知设置', path: '/notification-settings' },
      { label: '审批设置', path: '/approval-settings' },
      { label: '客档设置', path: '/people/settings' },
    ] },
    { label: '系统', items: [
      { label: '操作审计', path: '/audit' },
      { label: '运行与恢复', path: '/operations' },
    ] },
    { label: '更多', items: [{ label: '导入旧房卡汇总', path: '/card-ledger/import' }] },
  ] },
];

export function itemsForGroup(group: NavGroup): NavItem[] {
  return [...group.items, ...(group.subgroups ?? []).flatMap(subgroup => subgroup.items)];
}

export function visibleGroups(has: (capability: Capability) => boolean, options: { accountsAvailable?: boolean } = {}): NavGroup[] {
  const visible = (item: NavItem) => canVisit(item.path, has) && (item.path !== '/accounts' || options.accountsAvailable !== false);
  return NAV_GROUPS.map(group => ({
    ...group,
    items: group.items.filter(visible),
    ...(group.subgroups ? {
      subgroups: group.subgroups.map(subgroup => ({
        ...subgroup,
        items: subgroup.items.filter(visible),
      })).filter(subgroup => subgroup.items.length > 0),
    } : {}),
  })).filter(group => itemsForGroup(group).length > 0);
}

const DETAIL_ENTRANCES = [
  { prefix: '/device-commands', path: '/devices' },
  { prefix: '/device-move-preparations', path: '/devices' },
  { prefix: '/room-lock-checkout', path: '/key-cards' },
];

function matchesPath(path: string, prefix: string): boolean {
  return path === prefix || (prefix !== '/' && path.startsWith(`${prefix}/`));
}

export function activeItem(path: string): NavItem | undefined {
  const pathname = path.split(/[?#]/, 1)[0] ?? path;
  const items = NAV_GROUPS.flatMap(itemsForGroup);
  const direct = items.filter(item => matchesPath(pathname, item.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (direct) return direct;
  const entrance = DETAIL_ENTRANCES.find(item => matchesPath(pathname, item.prefix));
  return entrance ? items.find(item => item.path === entrance.path) : undefined;
}

export interface MobileNavLink { kind: 'link'; label: string; path: string; icon: NavGroupKey | 'tasks' }
export interface MobileNavMore { kind: 'more'; label: string; icon: 'more' }
export type MobileNavItem = MobileNavLink | MobileNavMore;

/** Roles choose the arrangement; every destination comes from canVisit-filtered groups. */
export function mobileItems(groups: NavGroup[], roles: readonly Role[]): MobileNavItem[] {
  const items = groups.flatMap(itemsForGroup);
  const profile = roles.includes('ADMIN') ? 'admin' : roles.includes('FRONT_DESK') ? 'front' : roles.includes('HOUSEKEEPING') ? 'housekeeping' : 'pending';
  const slots: { label: string; path: string; icon: MobileNavLink['icon'] }[] = profile === 'housekeeping' ? [
    { label: '今日', path: '/', icon: 'today' },
    { label: '任务', path: '/tasks', icon: 'tasks' },
    { label: '房态', path: '/rooms', icon: 'rooms' },
  ] : profile === 'pending' ? [
    { label: '今日', path: '/', icon: 'today' },
  ] : [
    { label: '今日', path: '/', icon: 'today' },
    { label: '住宿', path: '/reservations', icon: 'stay' },
    { label: '房态', path: '/rooms', icon: 'rooms' },
    profile === 'admin' ? { label: '统计', path: '/reports', icon: 'reports' } : { label: '客档', path: '/people', icon: 'people' },
  ];
  const links: MobileNavItem[] = slots.filter(slot => items.some(item => item.path === slot.path))
    .map(slot => ({ kind: 'link' as const, ...slot }));
  if (profile === 'admin' || profile === 'front') links.push({ kind: 'more', label: '更多', icon: 'more' });
  return links;
}
