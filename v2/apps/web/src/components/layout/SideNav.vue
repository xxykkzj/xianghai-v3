<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { activeItem, itemsForGroup, type NavGroup } from '../../navigation';
const props = withDefaults(defineProps<{ groups: NavGroup[]; label?: string }>(), { label: '工作导航' });
const emit = defineEmits<{ navigate: [] }>();
const route = useRoute();
const activePath = computed(() => activeItem(route.path)?.path);
</script>

<template>
  <nav class="side-nav" :aria-label="props.label">
    <section v-for="group in groups" :key="group.key" class="nav-group" :aria-label="group.label">
      <h2 v-if="itemsForGroup(group).length > 1" class="group-label">{{ group.label }}</h2>
      <RouterLink v-for="item in group.items" :key="item.path" :to="item.path" class="nav-link" :class="{ active: activePath === item.path }" :aria-current="activePath === item.path ? 'page' : undefined" @click="emit('navigate')">{{ item.label }}</RouterLink>
      <section v-for="subgroup in group.subgroups" :key="subgroup.label" class="nav-subgroup">
        <h3 class="subgroup-label">{{ subgroup.label }}</h3>
        <RouterLink v-for="item in subgroup.items" :key="item.path" :to="item.path" class="nav-link" :class="{ active: activePath === item.path }" :aria-current="activePath === item.path ? 'page' : undefined" @click="emit('navigate')">{{ item.label }}</RouterLink>
      </section>
    </section>
  </nav>
</template>

<style scoped>
.side-nav { display: flex; flex-direction: column; gap: 16px; min-width: 0; padding: 16px 12px; }
.group-label { padding: 0 12px 4px; color: var(--temple-muted); font-size: 12px; line-height: 1.5; font-weight: 500; }
.subgroup-label { margin: 8px 0 4px; padding: 0 12px; color: var(--temple-muted); font-size: 12px; line-height: 1.5; font-weight: 400; }
.nav-link { min-height: 36px; padding: 7px 12px; display: flex; align-items: center; color: var(--temple-ink); line-height: 22px; border-radius: 6px; text-decoration: none; }
.nav-link:hover { background: var(--temple-blue-soft); color: var(--temple-blue); }
.nav-link.active { background: var(--temple-blue-soft); color: var(--temple-blue); font-weight: 600; }
</style>
