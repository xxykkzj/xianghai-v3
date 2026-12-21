import type { Capability } from '@hms/contracts';
import { canReadStayHistory } from './history/query';

export function routePath(path: string): string {
    return path.split(/[?#]/, 1)[0]?.replace(/\/$/, '').toLowerCase() || '/';
}

export function accountReturnPath(value: unknown, has: (capability: Capability) => boolean): string {
    if (typeof value !== 'string' || !/^\/(?![/\\])/u.test(value)) return '/';
    const base = 'https://hms.invalid';
    let url: URL;
    try { url = new URL(value, base); } catch { return '/'; }
    if (url.origin !== base || url.pathname.startsWith('//')) return '/';
    const path = routePath(url.pathname);
    if (['/my', '/login', '/auth/dingtalk/callback', '/forbidden'].includes(path) || !canVisit(path, has)) return '/';
    return url.pathname + url.search + url.hash;
}

export function passwordChangeLocation(returnTo: string) {
    return { path: '/my', query: { password: 'required', returnTo }, replace: true };
}

export function loginLocation(returnTo: unknown) {
    const safePath = accountReturnPath(returnTo, () => true);
    return safePath === '/' ? { path: '/login' } : { path: '/login', query: { returnTo: safePath } };
}

/** Shared by navigation and already-open pages after a role change. */
export function canVisit(location: string, has: (capability: Capability) => boolean): boolean {
    const path = routePath(location);
    if (path === '/history') return canReadStayHistory(has);
    if (path === '/card-ledger/import') return has('inventory.manage');
    if (path === '/operations' || path === '/audit' || path.startsWith('/audit/')) return has('audit.read');
    if (path === '/people/settings') return has('people.settings.manage');
    if (path === '/people/new') return has('people.manage');
    if (path.startsWith('/people')) return has('people.read');
    if (path.startsWith('/blacklists')) return has('blacklist.manage');
    if (path.startsWith('/device-commands')) return has('devices.commands');
    if (path === '/devices') return has('devices.read');
    if (path.startsWith('/reports')) return has('reports.read');
    if (path.startsWith('/approvals')) return has('approvals.read');
    if (path === '/approval-settings') return has('approval.mappings.manage') || has('approval.backfill.manage');
    if (path.startsWith('/notification')) return has('notifications.manage');
    if (path.startsWith('/tasks')) return has('tasks.read');
    if (path === '/wechat-bindings') return has('wechat.bindings.manage');
    if (path === '/team-categories') return has('team.categories.manage');
    if (path === '/stay-settings') return has('stay.settings.manage');
    if (path === '/key-cards' || path.startsWith('/room-lock-checkout/') || path.startsWith('/reservations')) return has('reservations.read');
    if (path === '/accounts') return has('staff.read');
    if (path === '/staff') return has('staff.read');
    if (path === '/rooms') return has('rooms.summary.read');
    if (path.startsWith('/inventory')) return has('inventory.manage');
    return true;
}
