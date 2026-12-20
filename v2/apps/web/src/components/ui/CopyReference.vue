<script setup lang="ts">
import { ref, watch } from 'vue';
const props = defineProps<{ reference: string }>();
const result = ref('');
watch(() => props.reference, () => { result.value = ''; });
async function copy() {
  const reference = props.reference;
  try {
    await navigator.clipboard.writeText(reference);
    if (props.reference === reference) result.value = '完整订单号已复制。';
  } catch {
    if (props.reference === reference) result.value = '无法复制，请选择完整订单号手动复制。';
  }
}
</script>
<template><span class="copy-reference"><el-button size="small" @click="copy">复制完整订单号</el-button><span role="status">{{ result }}</span></span></template>
<style scoped>.copy-reference { display: inline-flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; }.copy-reference [role="status"] { font-size: 12px; color: var(--temple-muted); }</style>
