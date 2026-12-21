<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import type { ApprovalDetail, CreateCardBatch } from '@hms/contracts';
import { batchTimeBounds, newBatchForm, parseBatchForm, purposeLabels, type FieldIssue, type RoomSelection } from '../../ledger/form';
import LedgerFieldHint from './LedgerFieldHint.vue';
import CardBatchRooms from './CardBatchRooms.vue';

const props = defineProps<{ approval: ApprovalDetail | null; team: boolean; disabled: boolean; canRegisterOnly: boolean; allowManualFallback: boolean }>();
const emit = defineEmits<{ save: [input: CreateCardBatch]; edited: [] }>();
const fields = reactive(newBatchForm(props.team, !!props.approval));
const progress = props.approval?.progress;
const expectedApprovalProgress = props.approval?.batches && progress ? {
  version: props.approval.version, total: progress.total, registered: progress.registered, batchCount: props.approval.batches.length,
} : undefined;
const initial = props.approval?.registration;
const arrivalOn = ref(initial?.arrivalOn ?? '');
const departureOn = ref(initial?.departureOn ?? '');
if (props.approval) {
  const remaining = progress?.remaining ?? 0;
  fields.recipientName = initial?.recipientName ?? '';
  fields.teamName = initial?.teamName ?? '';
  fields.headcount = remaining > 0 ? String(remaining) : '';
  fields.remarks = '审批编号：' + props.approval.instanceReference;
  fields.expiresOn = initial?.expiresOn ?? '';
}
const selection = ref<RoomSelection>({ rooms: [] });
const revealRoomIssue = ref(false);
const error = ref<FieldIssue>();
const manualFallback = ref(false);
const requestedTime = ref(false);
const showTime = computed(() => requestedTime.value || manualFallback.value);
const actualTime = ref('');
const timeBounds = ref(batchTimeBounds());
const roomIssue = computed(() => !selection.value.deferIssue || revealRoomIssue.value ? selection.value.issue : undefined);
const blocker = computed(() => roomIssue.value ?? (props.allowManualFallback && !manualFallback.value
  ? { field: 'manualFallback', error: '设备离线且已人工制卡时，请勾选人工补登。' } : undefined));
const hint = computed(() => blocker.value ?? error.value);
watch([fields, arrivalOn, departureOn, actualTime, showTime], () => { error.value = undefined; });
watch(showTime, shown => {
  if (shown) {
    timeBounds.value = batchTimeBounds();
    if (!actualTime.value) actualTime.value = timeBounds.value.latest;
  }
});

function submit(registerOnly = false) {
  if (props.disabled) return;
  revealRoomIssue.value = true;
  if (registerOnly ? selection.value.issue : blocker.value) return;
  const result = parseBatchForm(fields, selection.value.rooms, props.team, registerOnly,
    props.allowManualFallback && manualFallback.value, showTime.value ? actualTime.value : undefined);
  if (!result.input) {
    error.value = result;
    return;
  }
  if (arrivalOn.value && departureOn.value && arrivalOn.value >= departureOn.value) {
    error.value = { field: 'departureOn', error: '离开日期须晚于到达日期。' };
    return;
  }
  emit('save', {
    ...result.input, ...(props.approval ? { approvalInboxId: props.approval.id, expectedApprovalProgress } : {}),
    ...(arrivalOn.value ? { arrivalOn: arrivalOn.value } : {}),
    ...(departureOn.value ? { departureOn: departureOn.value } : {}),
  });
}
</script>

<template>
  <form class="ledger-fields" novalidate @input="emit('edited')" @submit.prevent="submit()">
    <template v-if="approval">
      <p>审批编号：{{ approval.instanceReference }}</p>
      <p v-if="progress && progress.remaining !== null">带入时已登记 {{ progress.registered }} 人 / 共 {{ progress.total }} 人，剩余 {{ progress.remaining }} 人</p>
      <p v-else>带入时人数待核对，可留空登记。</p>
      <div class="ledger-field-pair">
        <label>到达日期<input name="arrivalOn" v-model="arrivalOn" type="date" :disabled="disabled" /></label>
        <label>离开日期<input name="departureOn" v-model="departureOn" type="date" :disabled="disabled" /></label>
      </div>
      <p class="muted">计划日期仅作记录。选房后从实际制卡日占房，含到期日。</p>
    </template>
    <label>领卡人<input name="recipientName" v-model="fields.recipientName" autocomplete="off" maxlength="100" :disabled="disabled" required /></label>
    <div class="ledger-field-pair">
      <label>卡数<input name="cardCount" v-model="fields.cardCount" inputmode="numeric" :disabled="disabled" required /></label>
      <label>人数<input name="headcount" v-model="fields.headcount" inputmode="numeric" placeholder="未登记" :disabled="disabled" /></label>
    </div>
    <div class="ledger-field-pair">
      <label>用途
        <select name="purpose" v-model="fields.purpose" :disabled="disabled">
          <option v-for="(label, value) in purposeLabels" :key="value" :value="value">{{ label }}</option>
        </select>
      </label>
      <label>到期日<input name="expiresOn" v-model="fields.expiresOn" type="date" :disabled="disabled" required /></label>
    </div>
    <label>团队或部门<input name="teamName" v-model="fields.teamName" maxlength="200" autocomplete="off" :disabled="disabled" :required="team" /></label>
    <CardBatchRooms v-model="selection" v-model:manual-fallback="manualFallback" :allow-manual-fallback="allowManualFallback"
      :disabled="disabled" @edited="revealRoomIssue = false; emit('edited')" />
    <label v-if="!manualFallback" class="checkbox-label">
      <input name="requestedTime" v-model="requestedTime" type="checkbox" :disabled="disabled" @input.stop />不是现在发生的？
    </label>
    <label v-if="showTime">实际制卡时间（北京时间）
      <input name="actualTime" v-model="actualTime" type="datetime-local" :min="timeBounds.earliest" :max="timeBounds.latest" :disabled="disabled"
        @focus="timeBounds = batchTimeBounds()" @input.stop required />
    </label>
    <label>备注<textarea name="remarks" v-model="fields.remarks" rows="2" maxlength="2000" :disabled="disabled" /></label>
    <label>卡面号（选填）<input name="cardNumbers" v-model="fields.cardNumbers" autocomplete="off" placeholder="多个卡号用逗号分隔" :disabled="disabled" /></label>
    <LedgerFieldHint v-if="hint" :issue="hint" />
    <div class="ledger-actions">
      <el-button type="primary" native-type="submit" :disabled="disabled || !!blocker">保存登记</el-button>
      <el-button v-if="canRegisterOnly" :disabled="disabled || !!roomIssue" @click="submit(true)">只登记不占房</el-button>
    </div>
  </form>
</template>
