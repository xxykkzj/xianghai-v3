<script setup lang="ts">
import { computed, watch } from 'vue';
import { CardBatchListSchema, IdSchema } from '@hms/contracts';
import { useLatestRead } from '../../integrations/read';
import { cardBatchListRequest } from '../../ledger/api';
import { useSession } from '../../stores/session';
import OutcomeNotice from '../OutcomeNotice.vue';
import CardBatchDetail from './CardBatchDetail.vue';

const props = defineProps<{ batchId: string }>();
const session = useSession();
const canRead = computed(() => session.has('reservations.read'));
const id = computed(() => {
  const parsed = IdSchema.safeParse(props.batchId);
  return parsed.success ? parsed.data.toLowerCase() : null;
});
const reader = useLatestRead(CardBatchListSchema);
const batch = computed(() => reader.value.value?.items.find(item => item.id === id.value));

watch([id, canRead], ([batchId, allowed]) => {
  reader.invalidate();
  reader.value.value = null;
  if (allowed && batchId) void reader.load(cardBatchListRequest({ batchId, status: 'all', page: 1, pageSize: 1 }));
}, { immediate: true });
</script>

<template>
  <div v-if="canRead" data-testid="card-batch-preview">
    <p v-if="reader.loading.value" role="status">正在读取批次…</p>
    <OutcomeNotice v-else-if="reader.failure.value" :failure="reader.failure.value" />
    <CardBatchDetail v-else-if="batch" :batch="batch" disabled :can-manage="false" :can-register-only="false"
      :allow-manual-fallback="false" :room-clearance-required="false" />
    <p v-else>未找到此房卡批次。</p>
  </div>
</template>
