<script setup lang="ts">
import type { NavGroupKey, PrimaryNavItem } from '../../navigation';
import NavIcon from './NavIcon.vue';

defineProps<{ items: PrimaryNavItem[]; currentGroup?: NavGroupKey | undefined; activePath?: string | undefined; moreOpen: boolean }>();
const emit = defineEmits<{ openMore: [] }>();
</script>

<template>
  <nav class="mobile-tab-bar" aria-label="手机导航">
    <template v-for="tab in items" :key="tab.key">
      <RouterLink v-if="tab.kind === 'link'" :to="tab.path" class="mobile-tab" :class="{ active: currentGroup === tab.key }" :aria-current="currentGroup === tab.key ? (activePath === tab.path ? 'page' : 'true') : undefined">
        <NavIcon :name="tab.key" /><span>{{ tab.label }}</span>
      </RouterLink>
      <button v-else type="button" class="mobile-tab" :class="{ active: moreOpen || currentGroup === 'more' }" :aria-expanded="moreOpen" :aria-current="currentGroup === 'more' ? 'true' : undefined" aria-haspopup="dialog" @click="emit('openMore')">
        <NavIcon name="more" /><span>{{ tab.label }}</span>
      </button>
    </template>
  </nav>
</template>

<style scoped>
.mobile-tab-bar { position: fixed; bottom: 0; left: 0; right: 0; z-index: 30; display: flex; padding: 4px 8px calc(4px + env(safe-area-inset-bottom)); background: var(--temple-surface); border-top: 1px solid var(--temple-line); }
.mobile-tab { flex: 1; min-width: 0; min-height: 52px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; padding: 4px 2px; border: 0; border-radius: 6px; background: transparent; color: var(--temple-muted); text-decoration: none; font: inherit; font-size: 12px; line-height: 16px; white-space: nowrap; cursor: pointer; }
.mobile-tab.active { color: var(--temple-blue); background: var(--temple-blue-soft); font-weight: 600; }
.mobile-tab:hover { color: var(--temple-blue); }
@media (min-width: 768px) { .mobile-tab-bar { display: none; } }
</style>
