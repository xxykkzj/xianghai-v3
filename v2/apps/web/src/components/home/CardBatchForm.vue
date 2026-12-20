<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import type { ApprovalDetail, CreateCardBatch } from '@hms/contracts';
import { batchTimeBounds, newBatchForm, parseBatchForm, purposeLabels } from '../../ledger/form';
import CardBatchRooms from './CardBatchRooms.vue';

const props = defineProps<{ approval: ApprovalDetail | null; team: boolean; disabled: boolean; canRegisterOnly: boolean; allowManualFallback: boolean }>();
const emit = defineEmits<{ save: [input: CreateCardBatch]; edited: [] }>();
const fields = reactive(newBatchForm(props.team));
const initial = props.approval?.registration;
const arrivalOn = ref(initial?.arrivalOn ?? '');
const departureOn = ref(initial?.departureOn ?? '');
if (props.approval) {
  const remaining = props.approval.progress?.remaining ?? 0;
  fields.recipientName = initial?.recipientName ?? '';
  fields.teamName = initial?.teamName ?? '';
  fields.headcount = remaining > 0 ? String(remaining) : '';
  fields.remarks = '审批编号：' + props.approval.instanceReference;
  fields.expiresOn = initial?.expiresOn ?? '';
}
const selection = ref<{ rooms: CreateCardBatch['rooms']; ready: boolean }>({ rooms: [], ready: true });
const error = ref('');
const manualFallback = ref(false);
const requestedTime = ref(false);
const showTime = computed(() => requestedTime.value || manualFallback.value);
const actualTime = ref('');
const timeBounds = ref(batchTimeBounds());
watch(showTime, shown => {
  if (shown) {
    timeBounds.value = batchTimeBounds();
    if (!actualTime.value) actualTime.value = timeBounds.value.latest;
  }
});

function submit(registerOnly = false) {
  if (props.disabled || !selection.value.ready || (!registerOnly && props.allowManualFallback && !manualFallback.value)) return;
  const result = parseBatchForm(fields, selection.value.rooms, props.team, registerOnly,
    props.allowManualFallback && manualFallback.value, showTime.value ? actualTime.value : undefined);
  error.value = result.error ?? '';
  if (!result.input) return;
  if (arrivalOn.value && departureOn.value && arrivalOn.value >= departureOn.value) {
    error.value = '离开日期须晚于到达日期。';
    return;
  }
  emit('save', {
    ...result.input, ...(props.approval ? { approvalInboxId: props.approval.id } : {}),
    ...(arrivalOn.value ? { arrivalOn: arrivalOn.value } : {}),
    ...(departureOn.value ? { departureOn: departureOn.value } : {}),
  });
}
</script>

<template>
  <form class="ledger-fields" novalidate @input="emit('edited')" @submit.prevent="submit()">
    <template v-if="approval">
      <p>审批编号：{{ approval.instanceReference }}</p>
      <div class="ledger-field-pair">
        <label>到达日期<input v-model="arrivalOn" type="date" :disabled="disabled" /></label>
        <label>离开日期<input v-model="departureOn" type="date" :disabled="disabled" /></label>
      </div>
      <p class="muted">计划日期仅作记录。选房后从实际制卡日占房，含到期日。</p>
    </template>
    <label>领卡人<input v-model="fields.recipientName" autocomplete="off" maxlength="100" :disabled="disabled" required /></label>
    <div class="ledger-field-pair">
      <label>卡数<input v-model="fields.cardCount" inputmode="numeric" :disabled="disabled" required /></label>
      <label>人数<input v-model="fields.headcount" inputmode="numeric" placeholder="未登记" :disabled="disabled" /></label>
    </div>
    <div class="ledger-field-pair">
      <label>用途
        <select v-model="fields.purpose" :disabled="disabled">
          <option v-for="(label, value) in purposeLabels" :key="value" :value="value">{{ label }}</option>
        </select>
      </label>
      <label>到期日<input v-model="fields.expiresOn" type="date" :disabled="disabled" required /></label>
    </div>
    <label>团队或部门<input v-model="fields.teamName" maxlength="200" autocomplete="off" :disabled="disabled" :required="team" /></label>
    <CardBatchRooms v-model="selection" v-model:manual-fallback="manualFallback" :allow-manual-fallback="allowManualFallback"
      :disabled="disabled" @edited="emit('edited')" />
    <label v-if="!manualFallback" class="checkbox-label">
      <input v-model="requestedTime" type="checkbox" :disabled="disabled" @input.stop />不是现在发生的？
    </label>
    <label v-if="showTime">实际制卡时间（北京时间）
      <input v-model="actualTime" type="datetime-local" :min="timeBounds.earliest" :max="timeBounds.latest" :disabled="disabled"
        @focus="timeBounds = batchTimeBounds()" @input.stop required />
    </label>
    <label>备注<textarea v-model="fields.remarks" rows="2" maxlength="2000" :disabled="disabled" /></label>
    <label>卡面号（选填）<input v-model="fields.cardNumbers" autocomplete="off" placeholder="多个卡号用逗号分隔" :disabled="disabled" /></label>
    <p v-if="error" class="verification-note" role="alert">{{ error }}</p>
    <div class="ledger-actions">
      <el-button type="primary" native-type="submit" :disabled="disabled || !selection.ready || (allowManualFallback && !manualFallback)">保存登记</el-button>
      <el-button v-if="canRegisterOnly" :disabled="disabled || !selection.ready" @click="submit(true)">只登记不占房</el-button>
    </div>
  </form>
</template>
