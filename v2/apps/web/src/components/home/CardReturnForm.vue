<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { LocationQuery } from 'vue-router';
import type { CardBatch, ReturnCards } from '@hms/contracts';
import {
  defaultDeparture, departureRooms, parseReturnForm, returnFormIssue, roomLabel, type FieldIssue, type ReturnMode,
} from '../../ledger/form';
import { initialDepartureLinks, remainingCards } from '../../ledger/status';
import LedgerFieldHint from './LedgerFieldHint.vue';

const props = defineProps<{ batch: CardBatch; disabled: boolean; requireReselection: boolean; sourceRoom: LocationQuery[string] | undefined }>();
const emit = defineEmits<{ save: [input: ReturnCards] }>();
const remaining = computed(() => remainingCards(props.batch));
const mode = ref<ReturnMode>(remaining.value === 0 ? 'lock' : props.requireReselection ? null : 'all');
const amount = ref('');
const disabledInLock = ref(false);
const rooms = computed(() => departureRooms(props.batch));
const depart = ref(false);
watch(mode, value => {
  depart.value = !props.requireReselection && defaultDeparture(value, props.batch.expiresOn, rooms.value.length > 0, remaining.value);
}, { immediate: true });
const initialLinks = initialDepartureLinks(rooms.value, props.sourceRoom);
const selectedLinks = ref(props.requireReselection ? [] : initialLinks ?? []);
const result = computed(() => parseReturnForm(mode.value, amount.value, props.batch, disabledInLock.value,
  depart.value ? rooms.value.filter(room => selectedLinks.value.includes(room.linkId)) : undefined));
const issue = computed<FieldIssue | undefined>(() =>
  returnFormIssue(mode.value, amount.value, props.batch, disabledInLock.value, depart.value, rooms.value, selectedLinks.value)
  ?? (!result.value ? { field: depart.value ? 'depart' : 'disabledInLock', error: '请核对收回或离店选项。' } : undefined),
);
const submitLabel = computed(() => {
  if (!mode.value) return '确认办理';
  if (mode.value === 'lock') return depart.value || props.batch.markedDisabledInLock ? '确认离店' : '确认补记注销';
  return depart.value ? '确认收回并离店' : '确认收回';
});

function submit() {
  if (!props.disabled && result.value) emit('save', result.value);
}
</script>

<template>
  <p v-if="!initialLinks" role="alert">来源房间已离店或不在本批在住房间中，请回房态核对。</p>
  <form v-else class="ledger-fields" @submit.prevent="submit">
    <p>{{ batch.recipientName }} · 未收 {{ remaining }} 张（已收 {{ batch.returnedCount }} / {{ batch.cardCount }}）</p>
    <p>到期日 {{ batch.expiresOn }}（北京时间）</p>
    <fieldset v-if="remaining > 0" name="returnMode" tabindex="-1" :disabled="disabled">
      <legend>{{ sourceRoom ? '收卡按整批计算，离店只退勾选的房间' : '收回范围' }}</legend>
      <label class="checkbox-label"><input v-model="mode" type="radio" value="all" />收回全部 {{ remaining }} 张</label>
      <label class="checkbox-label"><input v-model="mode" type="radio" value="partial" />部分收回</label>
      <label v-if="!batch.markedDisabledInLock || rooms.length" class="checkbox-label">
        <input v-model="mode" type="radio" value="lock" />{{ batch.markedDisabledInLock ? '本次不收卡' : '仅补记必达注销' }}
      </label>
    </fieldset>
    <label v-if="mode === 'partial'">本次收回张数
      <input name="amount" v-model="amount" inputmode="numeric" :disabled="disabled" />
    </label>
    <template v-if="rooms.length">
      <label class="checkbox-label">
        <input name="depart" v-model="depart" type="checkbox" :disabled="disabled || !mode" />{{ !remaining || (mode === 'lock' && batch.markedDisabledInLock) ? '办理离店' : '同时办理离店' }}
      </label>
      <fieldset v-if="depart" :disabled="disabled">
        <legend>本次离店房间</legend>
        <label v-for="room in rooms" :key="room.linkId" class="checkbox-label">
          <input :name="'departure-' + room.linkId" v-model="selectedLinks" type="checkbox" :value="room.linkId" />{{ roomLabel(room) }}
        </label>
      </fieldset>
    </template>
    <p>必达注销：{{ batch.markedDisabledInLock ? '已确认' : '未确认' }}</p>
    <label v-if="!batch.markedDisabledInLock" class="checkbox-label">
      <input name="disabledInLock" v-model="disabledInLock" type="checkbox" :disabled="disabled || !mode" />已在必达确认本批全部注销
    </label>
    <p v-if="disabledInLock && batch.rooms.length">本次确认注销的全部房间：{{ batch.rooms.map(roomLabel).join('、') }}</p>
    <LedgerFieldHint v-if="issue" :issue="issue" />
    <div class="ledger-actions">
      <el-button type="primary" native-type="submit" :disabled="disabled || !result">{{ submitLabel }}</el-button>
    </div>
  </form>
</template>
