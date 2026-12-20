<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { activeItem, itemsForGroup, type NavGroup } from '../../navigation';
const props = defineProps<{ group?: NavGroup }>();
const route = useRoute();
const items = computed(() => props.group ? itemsForGroup(props.group) : []);
const activePath = computed(() => activeItem(route.path)?.path);
const menu = ref<HTMLDetailsElement>();
const activeLabel = computed(() => items.value.find(item => item.path === activePath.value)?.label ?? props.group?.label);
function closeMenu(returnFocus = false) {
  if (!menu.value?.open) return;
  menu.value.open = false;
  if (returnFocus) menu.value.querySelector('summary')?.focus();
}
function closeOutside(event: PointerEvent) {
  if (event.target instanceof Node && !menu.value?.contains(event.target)) closeMenu();
}
watch(() => route.path, () => closeMenu());
onMounted(() => document.addEventListener('pointerdown', closeOutside));
onBeforeUnmount(() => document.removeEventListener('pointerdown', closeOutside));
</script>

<template>
  <nav v-if="items.length > 1" class="section-tabs" :class="{ 'section-tabs-many': items.length > 4 }" aria-label="同组导航">
    <div class="section-tab-links">
      <RouterLink v-for="item in items" :key="item.path" :to="item.path" :class="{ active: activePath === item.path }" :aria-current="activePath === item.path ? 'page' : undefined">{{ item.label }}</RouterLink>
    </div>
    <details v-if="items.length > 4" ref="menu" class="section-tabs-menu" @keydown.esc.stop.prevent="closeMenu(true)">
      <summary>{{ activeLabel }} · 切换同组页面</summary>
      <div class="section-tab-menu-links">
        <RouterLink v-for="item in items" :key="item.path" :to="item.path" :class="{ active: activePath === item.path }" :aria-current="activePath === item.path ? 'page' : undefined">{{ item.label }}</RouterLink>
      </div>
    </details>
  </nav>
</template>

<style scoped>
.section-tabs { position: relative; margin: 0 0 var(--space-4); border-bottom: 1px solid var(--temple-line); }
.section-tab-links { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-4); }
.section-tabs a { padding: 8px 0; border-bottom: 2px solid transparent; color: var(--temple-muted); text-decoration: none; min-height: 36px; }
.section-tabs a:hover { color: var(--temple-blue); }
.section-tabs a.active { color: var(--temple-blue); border-bottom-color: var(--temple-blue); font-weight: 600; }
.section-tabs-menu { display: none; }
@media (max-width: 1199px) {
  .section-tabs-many .section-tab-links { display: none; }
  .section-tabs-menu { display: block; }
  .section-tabs-menu summary { padding: var(--space-2) 0; min-height: 36px; color: var(--temple-blue); cursor: pointer; }
  .section-tab-menu-links { position: absolute; top: 100%; left: 0; right: 0; z-index: 20; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-1) var(--space-4); padding: var(--space-4); border: 1px solid var(--temple-line); border-radius: var(--radius); background: var(--temple-surface); box-shadow: var(--shadow-1); }
  .section-tab-menu-links a { padding: var(--space-2); border-radius: var(--radius); }
}
</style>
