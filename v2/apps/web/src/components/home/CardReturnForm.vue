<script setup lang="ts">
import { computed, ref } from 'vue';
import type { CardBatch, ReturnCards } from '@hms/contracts';
import { parseReturnForm } from '../../ledger/form';
import { remainingCards } from '../../ledger/status';

const props = defineProps<{ batch: CardBatch; disabled: boolean }>();
const emit = defineEmits<{ save: [input: ReturnCards] }>();
const mode = ref<'all' | 'partial' | 'lock'>(remainingCards(props.batch) > 0 ? 'all' : 'lock');
const amount = ref('');
const disabledInLock = ref(false);
const remaining = computed(() => remainingCards(props.batch));
const result = computed(() => parseReturnForm(mode.value, amount.value, remaining.value, disabledInLock.value));

function submit() {
  if (!props.disabled && result.value) emit('save', result.value);
}
</script>

<template>
  <form class="ledger-fields" @submit.prevent="submit">
    <p>{{ batch.recipientName }} · 未收 {{ remaining }} 张（已收 {{ batch.returnedCount }} / {{ batch.cardCount }}）</p>
    <fieldset v-if="remaining > 0" :disabled="disabled">
      <legend>收回范围</legend>
      <label class="checkbox-label"><input v-model="mode" type="radio" value="all" />收回全部 {{ remaining }} 张</label>
      <label class="checkbox-label"><input v-model="mode" type="radio" value="partial" />部分收回</label>
      <label v-if="!batch.markedDisabledInLock" class="checkbox-label"><input v-model="mode" type="radio" value="lock" />仅补记必达注销</label>
    </fieldset>
    <label v-if="mode === 'partial'">本次收回张数
      <input v-model="amount" inputmode="numeric" :disabled="disabled" />
    </label>
    <p v-if="mode === 'partial' && amount && !result" class="verification-note" role="status">请输入 1 至 {{ remaining }} 的整数。</p>
    <p>必达注销：{{ batch.markedDisabledInLock ? '已确认' : '未确认' }}</p>
    <label v-if="!batch.markedDisabledInLock" class="checkbox-label">
      <input v-model="disabledInLock" type="checkbox" :disabled="disabled" />已在必达确认本批全部注销
    </label>
    <div class="ledger-actions">
      <el-button type="primary" native-type="submit" :disabled="disabled || !result">{{ mode === 'lock' ? '确认补记注销' : '确认收回' }}</el-button>
    </div>
  </form>
</template>
