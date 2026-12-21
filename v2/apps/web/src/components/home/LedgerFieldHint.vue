<script setup lang="ts">
import type { FieldIssue } from '../../ledger/form';

const props = defineProps<{ issue: FieldIssue }>();
function locate(event: MouseEvent) {
  const form = (event.currentTarget as HTMLButtonElement).form;
  const target = form?.elements.namedItem(props.issue.field);
  if (target instanceof HTMLElement) {
    target.scrollIntoView({ block: 'center' });
    target.focus({ preventScroll: true });
  }
}
</script>

<template>
  <div role="status">
    <button type="button" class="field-hint" @click="locate">{{ issue.error }}</button>
  </div>
</template>

<style scoped>
.field-hint { font: inherit; color: var(--temple-blue); text-decoration: underline; background: none; border: 0; padding: 4px 0; text-align: left; cursor: pointer; }
</style>
