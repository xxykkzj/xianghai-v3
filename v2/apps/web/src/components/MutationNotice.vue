<script setup lang="ts">
import OutcomeNotice from './OutcomeNotice.vue';
import type { useMutation } from '../inventory/mutation';
defineProps<{ mutation: ReturnType<typeof useMutation> }>();
</script>
<template>
  <OutcomeNotice v-if="mutation.failure.value" :failure="mutation.failure.value" :can-reconcile="!!mutation.pending.value && !mutation.busy.value" @reconcile="mutation.reconcile" />
  <p v-if="mutation.success.value" class="success-notice" role="status">{{ mutation.success.value }}</p>
</template>
