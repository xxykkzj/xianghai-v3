<script setup lang="ts">
const backfill = defineModel<boolean>('backfill', { required: true });
const occurredAt = defineModel<string>('occurredAt', { required: true });
const reason = defineModel<string>('reason', { required: true });
defineProps<{ disabled?: boolean }>();
</script>
<template>
  <fieldset class="occurrence-fields" :disabled="disabled"><legend>发生时间</legend>
    <label class="checkbox-label"><input v-model="backfill" type="checkbox" />补登记过去实际发生的操作</label>
    <p v-if="!backfill" class="muted">使用服务器当前时间登记，业务日期按北京时间。</p>
    <div v-else class="reservation-fields"><label>实际发生时间（北京时间）<input v-model="occurredAt" type="datetime-local" required /></label><label>补登记原因<input v-model="reason" maxlength="500" required autocomplete="off" /></label></div>
  </fieldset>
</template>
