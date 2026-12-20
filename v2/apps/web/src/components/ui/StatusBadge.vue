<script setup lang="ts">
import { statusTokens, type StatusToken } from '../../status/tokens';

defineProps<{ state: StatusToken; label: string }>();
</script>

<template>
  <span class="status-badge" :class="{ 'status-badge-verify': state === 'verify', 'status-badge-non-guest': state === 'non-guest' }" :style="statusTokens[state]" :data-state="state">{{ label }}</span>
</template>

<style scoped>
.status-badge { display: inline-flex; align-items: center; max-width: 100%; padding: 2px var(--space-2); border: 1px solid transparent; border-radius: var(--radius); font-size: 12px; line-height: 1.6; vertical-align: middle; }
.status-badge-verify { border-color: var(--state-verify-text); }
.status-badge-non-guest { border: 1px dashed var(--temple-line); }
</style>
