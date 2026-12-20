<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue';
import { ClosureInputSchema, ClosurePreviewResponseSchema, ClosureResponseSchema, CancelClosureSchema, type RoomDetail, type ClosureTypeSchema } from '@hms/contracts';
import { useMutation } from '../inventory/mutation';
import { RequestFailure } from '../api';
import MutationNotice from './MutationNotice.vue';
import ConflictList from './ConflictList.vue';
const props = defineProps<{ room: RoomDetail; businessDate: string }>();
const emit = defineEmits<{ changed: [] }>();
const from = ref(props.businessDate); const to = ref(''); const type = ref<ReturnType<typeof ClosureTypeSchema.parse>>('MAINTENANCE'); const reason = ref('');
const cancelReason = ref('');
const preview = shallowRef<ReturnType<typeof ClosurePreviewResponseSchema.parse> | null>(null);
const mutation = useMutation(`closures-${props.room.id}`, {
  preview: { schema: ClosurePreviewResponseSchema, path: /^\/api\/rooms\/[a-f\d-]+\/closures\/preview$/ },
  create: { schema: ClosureResponseSchema, path: /^\/api\/rooms\/[a-f\d-]+\/closures$/ },
  cancel: { schema: ClosureResponseSchema, path: /^\/api\/closures\/[a-f\d-]+\/cancel$/ },
}, async (operation, value) => {
  if (operation === 'preview') { preview.value = ClosurePreviewResponseSchema.parse(value); mutation.success.value = ''; }
  else { preview.value = null; emit('changed'); }
});
watch([from, to, type, reason, () => props.room.version], () => { preview.value = null; });
function input() {
  const result = ClosureInputSchema.safeParse({ expectedVersion: props.room.version, during: { from: from.value, to: to.value }, type: type.value, reason: reason.value });
  if (!result.success) { mutation.failure.value = new RequestFailure('rejected', 'VALIDATION_ERROR', result.error.issues.map((issue) => issue.message).join('；')); return null; }
  return result.data;
}
async function check() { const body = input(); if (body) await mutation.submit('preview', `/api/rooms/${props.room.id}/closures/preview`, body); }
async function create() { const body = input(); if (body && preview.value?.allowed && preview.value.expectedVersion === props.room.version) await mutation.submit('create', `/api/rooms/${props.room.id}/closures`, body); }
async function cancel(id: string, version: number) {
  const result = CancelClosureSchema.safeParse({ expectedVersion: version, reason: cancelReason.value });
  if (!result.success) { mutation.failure.value = new RequestFailure('rejected', 'VALIDATION_ERROR', '请填写取消原因。'); return; }
  await mutation.submit('cancel', `/api/closures/${id}/cancel`, result.data);
}
const closureLabels = { MAINTENANCE: '维修', RESERVED: '保留', OTHER: '其他' };
</script>
<template>
  <section class="closure-section">
    <h3>停用记录</h3>
    <MutationNotice :mutation="mutation" />
    <ul v-if="room.closures.length" class="closure-list"><li v-for="closure in room.closures" :key="closure.id"><strong>{{ closure.during.from }} 至 {{ closure.during.to }}（不含）</strong><p>{{ closureLabels[closure.type] }} · {{ closure.reason }}</p><template v-if="closure.active"><label>取消原因<input v-model="cancelReason" maxlength="500" aria-label="取消原因" :disabled="mutation.blocked.value" /></label><el-button :disabled="mutation.blocked.value || !cancelReason.trim()" @click="cancel(closure.id, closure.version)">取消停用</el-button></template><p v-else class="muted">已取消：{{ closure.cancelReason }}</p></li></ul>
    <p v-else class="muted">暂无停用记录。</p>
    <form class="inventory-form" @submit.prevent="check">
      <fieldset :disabled="mutation.blocked.value"><legend>新增停用</legend>
        <label>停用开始日期<input v-model="from" type="date" required aria-label="停用开始日期" /></label>
        <label>停用结束日期<input v-model="to" type="date" required aria-label="停用结束日期" /><small>结束日期当天恢复使用；以业务时区为准。</small></label>
        <label>停用原因<select v-model="type" aria-label="停用原因"><option value="MAINTENANCE">维修</option><option value="RESERVED">保留</option><option value="OTHER">其他</option></select></label>
        <label>原因说明<input v-model="reason" required maxlength="500" aria-label="原因说明" /></label>
        <el-button native-type="submit" :loading="mutation.busy.value">检查停用冲突</el-button>
      </fieldset>
    </form>
    <template v-if="preview"><p v-if="preview.allowed" class="success-notice" role="status">未发现冲突。确认提交时仍会重新检查。</p><ConflictList v-else :conflicts="preview.conflicts" /><el-button v-if="preview.allowed" type="primary" :disabled="mutation.blocked.value" @click="create">确认停用</el-button></template>
  </section>
</template>
