<script setup lang="ts">
import { computed } from 'vue';
import HelpTip from './HelpTip.vue';

const props = defineProps<{ title: string; description?: string; help?: string }>();
// Long copy stays available in full, rather than being truncated to fit the header.
const longDescription = computed(() => Array.from(props.description ?? '').length > 40);
const description = computed(() => longDescription.value ? undefined : props.description);
const help = computed(() => props.help ?? (longDescription.value ? props.description : undefined));
</script>

<template>
  <header class="page-header">
    <div class="page-header-row">
      <div class="page-header-title"><h1>{{ title }}</h1><HelpTip v-if="help" :title="`${title}说明`">{{ help }}</HelpTip></div>
      <div v-if="$slots.actions" class="page-header-actions"><slot name="actions" /></div>
    </div>
    <p v-if="description" class="page-header-description">{{ description }}</p>
  </header>
</template>

<style scoped>
.page-header { margin-bottom: var(--space-4); min-width: 0; }
.page-header-row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-4); min-width: 0; }
.page-header-title { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
.page-header-title h1 { font: 600 22px/1.45 var(--temple-serif); letter-spacing: 0; overflow-wrap: anywhere; }
.page-header-actions { display: flex; align-items: center; flex-wrap: wrap; justify-content: flex-end; gap: var(--space-2); min-width: 0; }
.page-header-actions :deep(.el-button + .el-button) { margin-left: 0; }
.page-header-description { color: var(--temple-muted); margin-top: var(--space-1); font-size: 14px; }
@media (max-width: 767px) {
  .page-header-row { flex-wrap: wrap; gap: var(--space-2); }
  .page-header-actions { justify-content: flex-start; }
}
</style>
