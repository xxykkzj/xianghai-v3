<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { ElDrawer } from 'element-plus';
import type { Role } from '@hms/contracts';
import { activeItem, mobileItems, type MobileNavLink, type NavGroup } from '../../navigation';
import NavIcon from './NavIcon.vue';
import SideNav from './SideNav.vue';

const props = defineProps<{ groups: NavGroup[]; roles: readonly Role[] }>();
const route = useRoute();
const moreOpen = ref(false);
const tabs = computed(() => mobileItems(props.groups, props.roles));
const activePath = computed(() => activeItem(route.path)?.path);
const moreActive = computed(() => activePath.value !== undefined && !tabs.value.some(tab => tab.kind === 'link' && isActive(tab)));
function isActive(tab: MobileNavLink) {
  if (tab.path === '/reservations') return props.groups.find(group => group.key === 'stay')?.items.some(item => item.path === activePath.value) === true;
  if (tab.path === '/people') return props.groups.find(group => group.key === 'people')?.items.some(item => item.path === activePath.value) === true;
  if (tab.path === '/rooms' && !tabs.value.some(item => item.kind === 'link' && item.path === '/tasks')) return props.groups.find(group => group.key === 'rooms')?.items.some(item => item.path === activePath.value) === true;
  return activePath.value === tab.path;
}
watch(() => route.path, () => { moreOpen.value = false; });
watch(() => props.groups, () => { moreOpen.value = false; });
watch(() => props.roles.join('|'), () => { moreOpen.value = false; });
let desktopQuery: MediaQueryList | undefined;
function closeOnDesktop() { if (desktopQuery?.matches) moreOpen.value = false; }
onMounted(() => {
  desktopQuery = window.matchMedia('(min-width: 768px)');
  desktopQuery.addEventListener('change', closeOnDesktop);
  closeOnDesktop();
});
onUnmounted(() => { desktopQuery?.removeEventListener('change', closeOnDesktop); });
</script>

<template>
  <nav class="mobile-tab-bar" aria-label="手机导航">
    <template v-for="tab in tabs" :key="tab.kind === 'link' ? tab.path : 'more'">
      <RouterLink v-if="tab.kind === 'link'" :to="tab.path" class="mobile-tab" :class="{ active: isActive(tab) }" :aria-current="isActive(tab) ? 'page' : undefined"><NavIcon :name="tab.icon" /><span>{{ tab.label }}</span></RouterLink>
      <button v-else type="button" class="mobile-tab" :class="{ active: moreOpen || moreActive }" :aria-expanded="moreOpen" @click="moreOpen = !moreOpen"><NavIcon :name="tab.icon" /><span>{{ tab.label }}</span></button>
    </template>
  </nav>
  <ElDrawer v-model="moreOpen" title="更多" direction="btt" size="78%" :append-to-body="true" :destroy-on-close="true" class="mobile-nav-drawer">
    <SideNav :groups="groups" label="更多导航" @navigate="moreOpen = false" />
  </ElDrawer>
</template>

<style scoped>
.mobile-tab-bar { position: fixed; bottom: 0; left: 0; right: 0; z-index: 30; display: flex; justify-content: space-around; padding: 4px 8px calc(4px + env(safe-area-inset-bottom)); background: var(--temple-surface); border-top: 1px solid var(--temple-line); }
.mobile-tab { flex: 1; min-width: 0; min-height: 52px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; padding: 4px; border: 0; border-radius: 6px; background: transparent; color: var(--temple-muted); text-decoration: none; font-size: 12px; cursor: pointer; }
.mobile-tab.active { color: var(--temple-blue); background: var(--temple-blue-soft); font-weight: 600; }
.mobile-tab:hover { color: var(--temple-blue); }
.mobile-nav-drawer :deep(.el-drawer__body) { padding: 0 8px 16px; }
@media (min-width: 768px) { .mobile-tab-bar { display: none; } }
</style>
