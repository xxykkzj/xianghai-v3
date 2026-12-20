<script setup lang="ts">
import type { NavGroup, NavGroupKey, PrimaryNavItem } from '../../navigation';
import NavIcon from './NavIcon.vue';

defineProps<{ primary?: PrimaryNavItem[]; moreGroup?: NavGroup; currentGroup?: NavGroupKey | undefined; activePath?: string | undefined; moreOpen?: boolean }>();
const emit = defineEmits<{ navigate: []; openMore: [] }>();
</script>

<template>
  <nav v-if="moreGroup" class="side-nav more-nav" aria-label="更多导航">
    <section v-for="subgroup in moreGroup.subgroups" :key="subgroup.label" class="nav-subgroup">
      <h2 class="subgroup-label">{{ subgroup.label }}</h2>
      <RouterLink v-for="item in subgroup.items" :key="item.path" :to="item.path" class="nav-link" :class="{ active: activePath === item.path }" :aria-current="activePath === item.path ? 'page' : undefined" @click="emit('navigate')">{{ item.label }}</RouterLink>
    </section>
  </nav>
  <nav v-else class="side-nav primary-nav" aria-label="工作导航">
    <template v-for="item in primary" :key="item.key">
      <RouterLink v-if="item.kind === 'link'" :to="item.path" class="nav-link" :class="{ active: currentGroup === item.key }" :aria-current="currentGroup === item.key ? (activePath === item.path ? 'page' : 'true') : undefined">
        <NavIcon :name="item.key" />{{ item.label }}
      </RouterLink>
      <button v-else type="button" class="nav-link" :class="{ active: moreOpen || currentGroup === 'more' }" :aria-expanded="moreOpen" :aria-current="currentGroup === 'more' ? 'true' : undefined" aria-haspopup="dialog" @click="emit('openMore')">
        <NavIcon name="more" />{{ item.label }}
      </button>
    </template>
  </nav>
</template>

<style scoped>
.side-nav { display: flex; flex-direction: column; gap: 4px; min-width: 0; padding: 12px; }
.more-nav { gap: 12px; padding: 0; }
.subgroup-label { margin: 0 0 4px; padding: 0 12px; color: var(--temple-muted); font-size: 12px; line-height: 1.5; font-weight: 500; }
.nav-link { min-height: 40px; padding: 8px 12px; display: flex; align-items: center; gap: 8px; color: var(--temple-ink); line-height: 22px; border-radius: 6px; text-decoration: none; }
button.nav-link { border: 0; background: transparent; font: inherit; cursor: pointer; }
.nav-link:hover, .nav-link.active { background: var(--temple-blue-soft); color: var(--temple-blue); }
.nav-link.active { font-weight: 600; }
@media (min-width: 768px) and (max-width: 1199px) {
  .primary-nav { flex-direction: row; flex-wrap: wrap; padding: 4px 12px; }
}
</style>
