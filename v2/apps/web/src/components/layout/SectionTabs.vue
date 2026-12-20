<script setup lang="ts">
import type { NavGroup } from '../../navigation';
defineProps<{ group: NavGroup; activePath?: string | undefined }>();
</script>

<template>
  <nav v-if="group.items.length > 1" class="section-tabs" aria-label="同组导航">
    <RouterLink v-for="item in group.items" :key="item.path" :to="item.path" :class="{ active: activePath === item.path }" :aria-current="activePath === item.path ? 'page' : undefined">{{ item.label }}</RouterLink>
  </nav>
</template>

<style scoped>
.section-tabs { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-4); margin: 0 0 var(--space-4); border-bottom: 1px solid var(--temple-line); }
.section-tabs a { padding: 8px 0; border-bottom: 2px solid transparent; color: var(--temple-muted); text-decoration: none; min-height: 36px; }
.section-tabs a:hover { color: var(--temple-blue); }
.section-tabs a.active { color: var(--temple-blue); border-bottom-color: var(--temple-blue); font-weight: 600; }
</style>
