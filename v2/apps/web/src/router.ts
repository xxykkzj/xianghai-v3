import { createRouter, createWebHistory, type RouteLocationNormalized } from 'vue-router';
import { useSession } from './stores/session';
import { onPasswordRequired } from './api';
import { runSessionNavigation, sessionNavigationPending } from './account-session';
import { accountReturnPath, canVisit, loginLocation, passwordChangeLocation, routePath } from './route-access';
const AuditView=()=>import('./views/AuditView.vue');
const OperationsView=()=>import('./views/OperationsView.vue');
const BlacklistsView=()=>import('./views/BlacklistsView.vue');
const BlacklistImportView=()=>import('./views/BlacklistImportView.vue');
const PeopleView=()=>import('./views/PeopleView.vue');
const PersonView=()=>import('./views/PersonView.vue');
const PersonCreateView=()=>import('./views/PersonCreateView.vue');
const PeopleSettingsView=()=>import('./views/PeopleSettingsView.vue');
const DevicesView=()=>import('./views/DevicesView.vue');
const DeviceCommandCreateView=()=>import('./views/DeviceCommandCreateView.vue');
const DeviceCommandView=()=>import('./views/DeviceCommandView.vue');
const RoomLockCheckoutView=()=>import('./views/RoomLockCheckoutView.vue');
const ReportsView=()=>import('./views/ReportsView.vue');
const DingTalkCallbackView=()=>import('./views/DingTalkCallbackView.vue');
const UnregisteredDraftView=()=>import('./views/UnregisteredDraftView.vue');
const ApprovalsView=()=>import('./views/ApprovalsView.vue');
const ApprovalDetailView=()=>import('./views/ApprovalDetailView.vue');
const ApprovalSettingsView=()=>import('./views/ApprovalSettingsView.vue');
const NotificationsView=()=>import('./views/NotificationsView.vue');
const NotificationSettingsView=()=>import('./views/NotificationSettingsView.vue');
import HomeView from './views/HomeView.vue';
import LoginView from './views/LoginView.vue';
import StaffView from './views/StaffView.vue';
import RoomsView from './views/RoomsView.vue';
import InventoryView from './views/InventoryView.vue';
import InventoryImportView from './views/InventoryImportView.vue';
import ReservationsView from './views/ReservationsView.vue';
import ReservationDraftView from './views/ReservationDraftView.vue';
import ReservationDetailView from './views/ReservationDetailView.vue';
import ForbiddenView from './views/ForbiddenView.vue';
import KeyCardsView from './views/KeyCardsView.vue';
import StaySettingsView from './views/StaySettingsView.vue';
import TasksView from './views/TasksView.vue';
import TaskDetailView from './views/TaskDetailView.vue';
import WechatBindingsView from './views/WechatBindingsView.vue';
import TeamCategoriesView from './views/TeamCategoriesView.vue';

export const router = createRouter({
  history: createWebHistory(),
  scrollBehavior(to, _from, savedPosition) {
    if (to.path === '/my' && to.query['password'] === 'required') return { left: 0, top: 0 };
    if (savedPosition) return savedPosition;
    // A long login form must not leave the new workbench below its first viewport.
    // Hash targets retain their existing data-ready focus and scroll handling.
    if ((to.path === '/' || to.path === '/my') && !to.hash) return { left: 0, top: 0 };
    return false;
  },
  routes: [
    { path: '/', component: HomeView },
    { path: '/history', component: () => import('./views/StayHistoryView.vue') },
    { path: '/audit', component: AuditView },
    { path: '/audit/:entityType/:entityId', component: AuditView },
    { path: '/operations', component: OperationsView },
    { path: '/blacklists', component: BlacklistsView },
    { path: '/blacklists/import/:id?', component: BlacklistImportView },
    { path: '/people', component: PeopleView },
    { path: '/people/new', component: PersonCreateView },
    { path: '/people/settings', component: PeopleSettingsView },
    { path: '/people/:id', component: PersonView },
    { path: '/reports', component: ReportsView },
    { path: '/devices', component: DevicesView },
    { path: '/device-commands/new', component: DeviceCommandCreateView },
    { path: '/device-commands/:id', component: DeviceCommandView },
    { path: '/room-lock-checkout/:roomId', component: RoomLockCheckoutView },
    { path: '/login', component: LoginView },
    { path: '/auth/dingtalk/callback', component: DingTalkCallbackView },
    { path: '/approvals', component: ApprovalsView },
    { path: '/approvals/:id', component: ApprovalDetailView },
    { path: '/approval-settings', component: ApprovalSettingsView },
    { path: '/notifications', component: NotificationsView },
    { path: '/notification-settings', component: NotificationSettingsView },
    { path: '/reservations/unregistered/drafts/:draftId', component: UnregisteredDraftView },
    { path: '/staff', component: StaffView },
    { path: '/my', component: () => import('./views/MyAccountView.vue') },
    { path: '/accounts', component: () => import('./views/AccountsView.vue') },
    { path: '/rooms', component: RoomsView },
    { path: '/inventory', component: InventoryView },
    { path: '/inventory/import', component: InventoryImportView },
    { path: '/reservations', component: ReservationsView },
    { path: '/reservations/drafts/:draftId', component: ReservationDraftView },
    { path: '/reservations/:id', component: ReservationDetailView },
    { path: '/key-cards', component: KeyCardsView },
    { path: '/card-ledger/import', component: () => import('./views/LedgerImportView.vue') },
    { path: '/stay-settings', component: StaySettingsView },
    { path: '/team-categories', component: TeamCategoriesView },
    { path: '/tasks', component: TasksView },
    { path: '/tasks/:id', component: TaskDetailView },
    { path: '/wechat-bindings', component: WechatBindingsView },
    { path: '/forbidden', component: ForbiddenView },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
});

function sessionRedirect(to: RouteLocationNormalized, store: ReturnType<typeof useSession>, forbidden = '/forbidden') {
  const path = routePath(to.path);
  if (path === '/auth/dingtalk/callback') return;
  if (!store.session) {
    if (path !== '/login') return loginLocation(path === '/my' ? to.query['returnTo'] : to.fullPath);
    return;
  }
  if (path === '/login') return accountReturnPath(to.query['returnTo'], store.has);
  const setup = store.session.accountSetup;
  if (setup?.profileCompleted && setup.mustChangePassword && path !== '/my') {
    return passwordChangeLocation(accountReturnPath(to.fullPath, store.has));
  }
  if (!canVisit(path, store.has)) return forbidden;
}

let guardedRoute: RouteLocationNormalized | undefined;
function checkGuard(to: RouteLocationNormalized) {
  const target = sessionRedirect(to, useSession());
  // A redirect to the current page can finish as a duplicate without running another guard.
  if (target) finishGuard(to);
  return target ?? true;
}
router.beforeEach(async (to) => {
  guardedRoute = to;
  // The callback clears credentials from its URL before making any API request.
  if (routePath(to.path) === '/auth/dingtalk/callback') return true;
  await useSession().refresh();
  return checkGuard(to);
});
router.beforeResolve(checkGuard);
function finishGuard(to: RouteLocationNormalized) {
  if (guardedRoute === to) guardedRoute = undefined;
}
router.afterEach(finishGuard);
router.onError((_error, to) => finishGuard(to));

export async function correctSessionRoute() {
  // Navigations already in flight are checked against the session by the guards.
  if (guardedRoute || sessionNavigationPending(router)) return;
  const route = router.currentRoute.value;
  if (routePath(route.path) === '/login') return;
  const store = useSession();
  const target = sessionRedirect(route, store, store.roles.length ? '/forbidden' : '/');
  if (target) await runSessionNavigation(router, () => router.replace(target));
}

onPasswordRequired(() => {
  const store = useSession();
  const csrf = store.session?.csrfToken;
  return () => {
    // A response for the old session can arrive after the password and session have changed.
    if (!csrf || store.session?.csrfToken !== csrf || guardedRoute || sessionNavigationPending(router)) return;
    const route = router.currentRoute.value;
    const accountPage = routePath(route.path) === '/my';
    if (accountPage && route.query['password'] === 'required') return;
    const returnTo = accountReturnPath(accountPage ? route.query['returnTo'] : route.fullPath, store.has);
    void runSessionNavigation(router, () => router.replace(passwordChangeLocation(returnTo)));
  };
});
