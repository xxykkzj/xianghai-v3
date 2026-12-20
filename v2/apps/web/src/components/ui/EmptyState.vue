<script setup lang="ts">
defineProps<{ text: string }>();
</script>

<template>
  <div class="empty-state-message"><p>{{ text }}</p><div v-if="$slots.action" class="empty-state-action"><slot name="action" /></div></div>
</template>

<style scoped>
.empty-state-message { padding: var(--space-5); margin-bottom: var(--space-4); text-align: center; color: var(--temple-muted); border: 1px solid var(--temple-line); border-radius: var(--radius); background: var(--temple-surface); }
.empty-state-action { display: flex; justify-content: center; gap: var(--space-2); margin-top: var(--space-3); }
</style>
