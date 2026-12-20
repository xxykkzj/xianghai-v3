<script setup lang="ts">
import type { NavGroupKey } from '../../navigation';
defineProps<{ name: NavGroupKey | 'tasks' | 'more' }>();
</script>

<template>
  <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <g v-if="name === 'today'"><path d="m3 11 9-8 9 8" /><path d="M5 10v10h5v-6h4v6h5V10" /></g>
    <g v-else-if="name === 'stay'"><rect x="4" y="5" width="16" height="16" rx="2" /><path d="M8 3v4m8-4v4M4 10h16m-12 5h3m2 0h3m-8 3h3" /></g>
    <g v-else-if="name === 'rooms'"><path d="M5 21V3h14v18M3 21h18M9 7h1m4 0h1m-6 4h1m4 0h1m-6 4h1m4 0h1m-4 6v-3h2v3" /></g>
    <g v-else-if="name === 'people'"><circle cx="9" cy="8" r="3" /><path d="M3 20v-2a6 6 0 0 1 12 0v2m1-15a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 4v2" /></g>
    <g v-else-if="name === 'reports'"><path d="M4 3v18h17M8 17v-5m5 5V7m5 10V4" /></g>
    <g v-else-if="name === 'tasks'"><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 3h6v3H9zm-1 9 2 2 5-5m-7 9h8" /></g>
    <g v-else-if="name === 'admin'"><circle cx="12" cy="12" r="3" /><path d="m10 3-.5 3-2 .9L5 5.5 2.5 10 5 11.5v2L2.5 15 5 19.5 7.5 18l2 .9.5 3h4l.5-3 2-.9 2.5 1.5 2.5-4.5-2.5-1.5v-2L21.5 10 19 5.5 16.5 7l-2-.9L14 3Z" /></g>
    <g v-else><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></g>
  </svg>
</template>

<style scoped>
.nav-icon { width: 20px; height: 20px; flex: none; }
</style>
