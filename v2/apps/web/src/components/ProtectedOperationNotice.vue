<script setup lang="ts">
import OutcomeNotice from './OutcomeNotice.vue';
import type { useProtectedOperation } from '../reservations/operation';
defineProps<{ operation: ReturnType<typeof useProtectedOperation> }>();
</script>
<template>
  <OutcomeNotice v-if="operation.failure.value" :failure="operation.failure.value"
    :can-reconcile="!!operation.pendingKey.value && !operation.busy.value && !operation.awaitingAcknowledgement.value" @reconcile="operation.reconcile" />
  <el-button v-if="operation.awaitingAcknowledgement.value" :disabled="operation.busy.value" @click="operation.acknowledge">已知道</el-button>
  <p v-if="operation.canReenterRequest.value" class="notice" role="status">服务器尚无回执。请重新填写后提交，系统会沿用原操作编号核对，不会另开编号；若原操作稍后完成，将先核对原结果。</p>
  <p v-if="operation.success.value" class="success-notice" role="status">{{ operation.success.value }}</p>
</template>
