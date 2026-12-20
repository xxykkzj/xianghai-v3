import { createRouter, createWebHistory } from 'vue-router';
import { useSession } from './stores/session';
import { canVisit } from './route-access';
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
const DeviceMoveCreateView=()=>import('./views/DeviceMoveCreateView.vue');
const DeviceMovePreparationView=()=>import('./views/DeviceMovePreparationView.vue');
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
    if (savedPosition) return savedPosition;
    // A long login form must not leave the new workbench below its first viewport.
    // Hash targets retain their existing data-ready focus and scroll handling.
    if (to.path === '/' && !to.hash) return { left: 0, top: 0 };
    return false;
  },
  routes: [
    { path: '/', component: HomeView },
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
    { path: '/device-move-preparations/new', component: DeviceMoveCreateView },
    { path: '/device-move-preparations/:id', component: DeviceMovePreparationView },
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

router.beforeEach(async (to) => {
  // The callback clears credentials from its URL before making any API request.
  if (to.path === '/auth/dingtalk/callback') return true;
  const store = useSession();
  await store.refresh();
  if (!store.session && !['/login','/auth/dingtalk/callback'].includes(to.path)) return '/login';
  if (store.session && to.path === '/login') return '/';
  if (!canVisit(to.path, store.has)) return '/forbidden';
  return true;
});
