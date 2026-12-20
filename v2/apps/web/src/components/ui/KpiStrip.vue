<script setup lang="ts">
interface KpiItem { label: string; value: number | null; onClick?: () => void }
defineProps<{ items: readonly KpiItem[] }>();
</script>

<template>
  <div class="kpi-strip">
    <component :is="item.onClick ? 'button' : 'div'" v-for="item in items" :key="item.label" :type="item.onClick ? 'button' : undefined" class="kpi-item" :class="{ 'kpi-clickable': item.onClick }" :aria-label="item.onClick ? `${item.label}：${item.value === null ? '未登记' : item.value}，查看明细` : undefined" @click="item.onClick?.()">
      <span class="kpi-value" :class="{ 'kpi-zero': item.value === 0, 'kpi-unknown': item.value === null }" :aria-label="item.value === null ? '未登记' : undefined">{{ item.value ?? '—' }}</span>
      <span class="kpi-label">{{ item.label }}</span>
    </component>
    <div v-if="$slots.action" class="kpi-action"><slot name="action" /></div>
  </div>
</template>

<style scoped>
.kpi-strip { display: flex; flex-wrap: wrap; border: 1px solid var(--temple-line); border-radius: var(--radius); background: var(--temple-surface); box-shadow: var(--shadow-1); overflow: hidden; }
.kpi-item { flex: 1 1 120px; min-width: 0; padding: var(--space-3) var(--space-4); display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-1); text-align: left; color: var(--temple-ink); background: transparent; border: 0; border-right: 1px solid var(--temple-line); }
.kpi-item:last-child { border-right: 0; }
.kpi-clickable { cursor: pointer; }
.kpi-clickable:hover { background: var(--temple-blue-soft); }
.kpi-clickable:focus-visible { outline-offset: -3px; }
.kpi-value { font: 600 28px/1.2 var(--font-num); font-variant-numeric: tabular-nums; }
.kpi-zero, .kpi-unknown { color: var(--temple-muted); font-weight: 400; }
.kpi-label { color: var(--temple-muted); font-size: 12px; }
.kpi-action { display: flex; align-items: center; justify-content: center; padding: var(--space-3) var(--space-4); }
@media (max-width: 767px) { .kpi-item { flex-basis: 33.333%; border-bottom: 1px solid var(--temple-line); }.kpi-action { width: 100%; } }
</style>
