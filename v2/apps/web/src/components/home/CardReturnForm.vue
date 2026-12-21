<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { CardBatch, ReturnCards } from '@hms/contracts';
import { defaultDeparture, departureRooms, parseReturnCount, parseReturnForm, roomLabel } from '../../ledger/form';
import { remainingCards } from '../../ledger/status';

const props = defineProps<{ batch: CardBatch; disabled: boolean }>();
const emit = defineEmits<{ save: [input: ReturnCards] }>();
const mode = ref<'all' | 'partial' | 'lock'>(remainingCards(props.batch) > 0 ? 'all' : 'lock');
const amount = ref('');
const disabledInLock = ref(false);
const remaining = computed(() => remainingCards(props.batch));
const rooms = computed(() => departureRooms(props.batch));
const depart = ref(false);
watch(mode, value => {
  depart.value = defaultDeparture(value, props.batch.expiresOn, rooms.value.length > 0);
}, { immediate: true });
const selectedLinks = ref(rooms.value.map(room => room.linkId));
const result = computed(() => parseReturnForm(mode.value, amount.value, props.batch, disabledInLock.value,
  depart.value ? rooms.value.filter(room => selectedLinks.value.includes(room.linkId)) : undefined));

function submit() {
  if (!props.disabled && result.value) emit('save', result.value);
}
</script>

<template>
  <form class="ledger-fields" @submit.prevent="submit">
    <p>{{ batch.recipientName }} · 未收 {{ remaining }} 张（已收 {{ batch.returnedCount }} / {{ batch.cardCount }}）</p>
    <p>到期日 {{ batch.expiresOn }}（北京时间）</p>
    <fieldset v-if="remaining > 0" :disabled="disabled">
      <legend>收回范围</legend>
      <label class="checkbox-label"><input v-model="mode" type="radio" value="all" />收回全部 {{ remaining }} 张</label>
      <label class="checkbox-label"><input v-model="mode" type="radio" value="partial" />部分收回</label>
      <label v-if="!batch.markedDisabledInLock" class="checkbox-label"><input v-model="mode" type="radio" value="lock" />仅补记必达注销</label>
    </fieldset>
    <label v-if="mode === 'partial'">本次收回张数
      <input v-model="amount" inputmode="numeric" :disabled="disabled" />
    </label>
    <p v-if="mode === 'partial' && amount && parseReturnCount(amount, remaining) === null" class="verification-note" role="status">请输入 1 至 {{ remaining }} 的整数。</p>
    <template v-if="rooms.length">
      <label class="checkbox-label">
        <input v-model="depart" type="checkbox" :disabled="disabled" />{{ remaining ? '同时办理离店' : '办理离店' }}
      </label>
      <fieldset v-if="depart" :disabled="disabled">
        <legend>本次离店房间</legend>
        <label v-for="room in rooms" :key="room.linkId" class="checkbox-label">
          <input v-model="selectedLinks" type="checkbox" :value="room.linkId" />{{ roomLabel(room) }}
        </label>
      </fieldset>
    </template>
    <p>必达注销：{{ batch.markedDisabledInLock ? '已确认' : '未确认' }}</p>
    <label v-if="!batch.markedDisabledInLock" class="checkbox-label">
      <input v-model="disabledInLock" type="checkbox" :disabled="disabled" />已在必达确认本批全部注销
    </label>
    <div class="ledger-actions">
      <el-button type="primary" native-type="submit" :disabled="disabled || !result">{{ depart ? (mode === 'lock' ? '确认离店' : '确认收回并离店') : mode === 'lock' ? '确认补记注销' : '确认收回' }}</el-button>
    </div>
  </form>
</template>
