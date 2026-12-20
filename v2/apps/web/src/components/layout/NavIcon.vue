<script setup lang="ts">
import type { NavGroupKey } from '../../navigation';
defineProps<{ name: NavGroupKey }>();
</script>

<template>
  <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <g v-if="name === 'ledger'"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 10h18M7 15h4" /></g>
    <g v-else-if="name === 'history'"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l4 2" /></g>
    <g v-else-if="name === 'rooms'"><path d="M5 21V3h14v18M3 21h18M9 7h1m4 0h1m-6 4h1m4 0h1m-6 4h1m4 0h1m-4 6v-3h2v3" /></g>
    <g v-else-if="name === 'home'"><path d="m3 11 9-8 9 8M5 10v10h5v-6h4v6h5V10" /></g>
    <g v-else><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></g>
  </svg>
</template>

<style scoped>
.nav-icon { width: 20px; height: 20px; flex: none; }
</style>
