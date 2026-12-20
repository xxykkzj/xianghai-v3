<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { AccountConfigSchema } from '@hms/contracts';
import { request } from '../../api';
import { canVisit } from '../../route-access';
import AccountWelcome from '../AccountWelcome.vue';
import { activeItem, itemsForGroup, visibleGroups } from '../../navigation';
import { useSession } from '../../stores/session';
import SideNav from './SideNav.vue';
import SectionTabs from './SectionTabs.vue';
import MobileTabBar from './MobileTabBar.vue';
import AccountMenu from './AccountMenu.vue';

const session = useSession();
const router = useRouter();
const route = useRoute();
const development = import.meta.env.DEV;
const navigationOpen = ref(false);
const formalAccounts = ref(false);
watch(() => session.session?.staff.id, async (id) => {
  formalAccounts.value = false;
  if (!id) return;
  try {
    const config = await request('/api/auth/password/config', AccountConfigSchema);
    if (session.session?.staff.id === id) formalAccounts.value = config.configured;
  } catch { formalAccounts.value = false; }
}, { immediate: true });
const groups = computed(() => visibleGroups(session.has, { accountsAvailable: formalAccounts.value }));
const currentGroup = computed(() => {
  const item = activeItem(route.path);
  return groups.value.find(group => itemsForGroup(group).some(entry => entry.path === item?.path));
});
watch(() => session.session, (value, previous) => {
  if (!value && previous) void router.replace('/login');
  else if (value && previous && !canVisit(route.path, session.has)) void router.replace(value.roles.length ? '/forbidden' : '/');
  navigationOpen.value = false;
});
watch(() => route.path, () => { navigationOpen.value = false; });
let middleScreen: MediaQueryList | undefined;
function closeOutsideMiddleScreen() {
  if (!middleScreen?.matches) navigationOpen.value = false;
}
onMounted(() => {
  middleScreen = window.matchMedia('(min-width: 768px) and (max-width: 1199px)');
  middleScreen.addEventListener('change', closeOutsideMiddleScreen);
});
onBeforeUnmount(() => middleScreen?.removeEventListener('change', closeOutsideMiddleScreen));
</script>

<template>
  <div class="workspace" :class="{ 'workspace-signed-in': session.session }">
    <a class="skip-link" href="#main-content">跳到页面内容</a>
    <div v-if="development" class="synthetic-banner">合成数据 · 本机开发</div>
    <header class="workspace-topbar">
      <div class="workspace-brand-group">
        <el-button v-if="session.session" class="navigation-toggle" aria-label="打开工作导航" :aria-expanded="navigationOpen" @click="navigationOpen = true">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
        </el-button>
        <RouterLink class="brand" to="/" aria-label="香海禅寺客房工作台"><span class="brand-seal" aria-hidden="true">香</span><span>香海禅寺 · 客房</span></RouterLink>
      </div>
      <AccountMenu v-if="session.session" />
    </header>
    <div class="workspace-body">
      <aside v-if="session.session" class="workspace-sidebar"><SideNav :groups="groups" /></aside>
      <main id="main-content" class="workspace-content" tabindex="-1">
        <div id="account-outcome" />
        <SectionTabs v-if="session.session && currentGroup" :group="currentGroup" />
        <RouterView v-slot="{ Component, route: viewRoute }"><component :is="Component" :key="`${viewRoute.path}:${session.epoch}`" /></RouterView>
      </main>
    </div>
    <AccountWelcome v-if="session.session" />
    <MobileTabBar v-if="session.session" :groups="groups" :roles="session.roles" />
    <el-drawer v-model="navigationOpen" title="工作导航" direction="ltr" size="min(320px, 100vw)" destroy-on-close>
      <SideNav :groups="groups" @navigate="navigationOpen = false" />
    </el-drawer>
  </div>
</template>
