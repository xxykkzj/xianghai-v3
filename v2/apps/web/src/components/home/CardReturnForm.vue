<script setup lang="ts">
import { computed, ref } from 'vue';
import type { CardBatch, ReturnCards } from '@hms/contracts';
import { parseReturnCount } from '../../ledger/form';
import { remainingCards } from '../../ledger/status';

const props = defineProps<{ batch: CardBatch; disabled: boolean }>();
const emit = defineEmits<{ save: [input: ReturnCards] }>();
const mode = ref<'all' | 'partial'>('all');
const amount = ref('');
const disabledInLock = ref(false);
const remaining = computed(() => remainingCards(props.batch));
const count = computed(() => parseReturnCount(mode.value === 'all' ? String(remaining.value) : amount.value, remaining.value));

function submit() {
  if (!props.disabled && count.value !== null) emit('save', {
    count: count.value,
    ...(disabledInLock.value ? { markedDisabledInLock: true } : {}),
  });
}
</script>

<template>
  <form class="ledger-fields" @submit.prevent="submit">
    <p>{{ batch.recipientName }} · 未收 {{ remaining }} 张（已收 {{ batch.returnedCount }} / {{ batch.cardCount }}）</p>
    <fieldset :disabled="disabled || remaining === 0">
      <legend>收回范围</legend>
      <label class="checkbox-label"><input v-model="mode" type="radio" value="all" />收回全部 {{ remaining }} 张</label>
      <label class="checkbox-label"><input v-model="mode" type="radio" value="partial" />部分收回</label>
    </fieldset>
    <label v-if="mode === 'partial'">本次收回张数
      <input v-model="amount" inputmode="numeric" :disabled="disabled" />
    </label>
    <p v-if="mode === 'partial' && amount && count === null" class="verification-note" role="status">请输入 1 至 {{ remaining }} 的整数。</p>
    <p>必达注销：{{ batch.markedDisabledInLock ? '已确认' : '未确认' }}</p>
    <label v-if="!batch.markedDisabledInLock" class="checkbox-label">
      <input v-model="disabledInLock" type="checkbox" :disabled="disabled" />已在必达确认本批全部注销
    </label>
    <div class="ledger-actions">
      <el-button type="primary" native-type="submit" :disabled="disabled || count === null">确认收回</el-button>
    </div>
  </form>
</template>
