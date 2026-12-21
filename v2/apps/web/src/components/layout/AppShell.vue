<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElDrawer } from 'element-plus';
import { AccountConfigSchema } from '@hms/contracts';
import { request } from '../../api';
import { accountReturnPath, canVisit } from '../../route-access';
import AccountWelcome from '../AccountWelcome.vue';
import { activeItem, itemsForGroup, mobileItems, visibleGroups } from '../../navigation';
import { useSession } from '../../stores/session';
import SideNav from './SideNav.vue';
import SectionTabs from './SectionTabs.vue';
import MobileTabBar from './MobileTabBar.vue';
import AccountMenu from './AccountMenu.vue';

const session = useSession();
const router = useRouter();
const route = useRoute();
const development = import.meta.env.DEV;
const moreOpen = ref(false);
const mobile = ref(false);
const formalAccounts = ref(false);
watch(() => session.session?.staff.id, async (id, _previous, onCleanup) => {
  formalAccounts.value = false;
  if (!id) return;
  let current = true;
  onCleanup(() => { current = false; });
  try {
    const config = await request('/api/auth/password/config', AccountConfigSchema);
    if (current) formalAccounts.value = config.configured;
  } catch {
    if (current) formalAccounts.value = false;
  }
}, { immediate: true });
const groups = computed(() => visibleGroups(session.has, { accountsAvailable: formalAccounts.value }));
const primary = computed(() => mobileItems(groups.value));
const moreGroup = computed(() => groups.value.find(group => group.key === 'more'));
const activePath = computed(() => activeItem(route.path)?.path);
const currentGroup = computed(() => groups.value.find(group => itemsForGroup(group).some(item => item.path === activePath.value)));
const routeAllowed = computed(() => canVisit(route.path, session.has));
const accountSetup = computed(() => session.session?.accountSetup);
const needsName = computed(() => accountSetup.value?.profileCompleted === false);
const needsPassword = computed(() => accountSetup.value?.mustChangePassword === true);
const accountPage = computed(() => route.path === '/my');
const showView = computed(() => routeAllowed.value && !needsName.value && (!needsPassword.value || accountPage.value));
watch(() => session.session, (value, previous) => {
  if (!value && previous) {
    const returnTo = accountReturnPath(route.query['returnTo'], () => true);
    void router.replace(accountPage.value && returnTo !== '/' ? { path: '/login', query: { returnTo } } : '/login');
  }
  else if (value && previous && !routeAllowed.value) void router.replace(value.roles.length ? '/forbidden' : '/');
  moreOpen.value = false;
});
watch(() => route.fullPath, () => { moreOpen.value = false; });
let mobileScreen: MediaQueryList | undefined;
function updateMobileScreen() {
  mobile.value = mobileScreen?.matches ?? false;
  moreOpen.value = false;
}
onMounted(() => {
  mobileScreen = window.matchMedia('(max-width: 767px)');
  mobileScreen.addEventListener('change', updateMobileScreen);
  updateMobileScreen();
});
onBeforeUnmount(() => mobileScreen?.removeEventListener('change', updateMobileScreen));
</script>

<template>
  <div class="workspace" :class="{ 'workspace-signed-in': session.session }">
    <a class="skip-link" href="#main-content">跳到页面内容</a>
    <div v-if="development" class="synthetic-banner">合成数据 · 本机开发</div>
    <header class="workspace-topbar">
      <div class="workspace-brand-group">
        <RouterLink class="brand" to="/" aria-label="香海禅寺客房工作台"><span class="brand-seal" aria-hidden="true">香</span><span>香海禅寺 · 客房</span></RouterLink>
      </div>
      <AccountMenu v-if="session.session" />
    </header>
    <div class="workspace-body">
      <aside v-if="session.session" class="workspace-sidebar">
        <SideNav :primary="primary" :current-group="currentGroup?.key" :active-path="activePath" :more-open="moreOpen" @open-more="moreOpen = true" />
      </aside>
      <main id="main-content" class="workspace-content" tabindex="-1">
        <div id="account-outcome">
          <p v-if="accountPage && !needsName && (needsPassword || route.query['password'] === 'required')" class="verification-note" role="alert">请先修改初始密码</p>
        </div>
        <SectionTabs v-if="session.session && currentGroup && currentGroup.key !== 'more'" :group="currentGroup" :active-path="activePath" />
        <RouterView v-slot="{ Component, route: viewRoute }"><component :is="Component" v-if="showView" :key="`${viewRoute.path}:${session.epoch}`" /></RouterView>
      </main>
    </div>
    <AccountWelcome v-if="needsName" :key="session.session?.staff.id ?? ''" />
    <MobileTabBar v-if="session.session" :items="primary" :current-group="currentGroup?.key" :active-path="activePath" :more-open="moreOpen" @open-more="moreOpen = true" />
    <ElDrawer v-if="session.session && moreGroup" v-model="moreOpen" title="更多" :direction="mobile ? 'btt' : 'ltr'" :size="mobile ? '78%' : 'min(360px, 100vw)'" append-to-body destroy-on-close>
      <SideNav :more-group="moreGroup" :active-path="activePath" @navigate="moreOpen = false" />
    </ElDrawer>
  </div>
</template>
