<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import { computed, ref, shallowRef } from 'vue';
import { ImportPreviewResponseSchema, ImportCommitResponseSchema, ImportCommitSchema, UploadFileSchema } from '@hms/contracts';
import { useMutation, uploadBody } from '../inventory/mutation';
import { RequestFailure, toFailure } from '../api';
import MutationNotice from '../components/MutationNotice.vue';
const file = shallowRef<File | null>(null);
const preview = shallowRef<ReturnType<typeof ImportPreviewResponseSchema.parse> | null>(null);
const result = shallowRef<ReturnType<typeof ImportCommitResponseSchema.parse> | null>(null);
const page = ref(0);
const displayedRows = computed(() => preview.value?.rows.slice(page.value * 50, (page.value + 1) * 50) ?? []);
const mutation = useMutation('import', {
  preview: { schema: ImportPreviewResponseSchema, path: /^\/api\/inventory\/imports\/preview$/ },
  commit: { schema: ImportCommitResponseSchema, path: /^\/api\/inventory\/imports\/[a-f\d-]+\/commit$/ },
}, async (operation, value) => {
  if (operation === 'preview') { preview.value = ImportPreviewResponseSchema.parse(value); page.value = 0; result.value = null; mutation.success.value = ''; }
  else { result.value = ImportCommitResponseSchema.parse(value); preview.value = null; mutation.success.value = `已导入 ${result.value.createdCount} 间房间。`; }
});
function choose(event: Event) {
  const input = event.target;
  if (input instanceof HTMLInputElement) { file.value = input.files?.[0] ?? null; preview.value = null; result.value = null; }
}
async function validate() {
  if (!file.value) return;
  try {
    const body = UploadFileSchema.parse(await uploadBody(file.value, 2 * 1024 * 1024));
    await mutation.submit('preview', '/api/inventory/imports/preview', body);
  } catch (error: unknown) { mutation.failure.value = error instanceof RequestFailure ? error : toFailure(error); }
}
async function commit() {
  const current = preview.value;
  if (!current?.canCommit || current.errors.length) return;
  await mutation.submit('commit', `/api/inventory/imports/${current.batchId}/commit`, ImportCommitSchema.parse({ contentHash: current.contentHash }));
}
</script>
<template>
  <section>
    <PageHeader title="校验后再导入" description="先校验文件，逐项核对后整批导入。" help="先建立文件引用的楼栋、楼层与房型。每行代表一间房；文件校验通过后，整批导入。任何一行有错，都不会导入部分房间。"><template #actions><RouterLink to="/inventory" class="text-link">返回房源维护</RouterLink></template></PageHeader>

    <MutationNotice :mutation="mutation" />
    <section class="inventory-panel import-upload"><h2>1. 准备文件</h2><p>请使用模板填写。客房需要房型；辅助房不计入客房与床位总数。坐标范围为 0 至 1。</p><a class="text-link" href="/api/inventory/imports/template" download="房源导入模板.xlsx">下载 Excel 模板</a>
      <form class="inventory-form" @submit.prevent="validate"><fieldset :disabled="mutation.blocked.value"><label>Excel 文件<input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" aria-label="Excel 文件" @change="choose" /><small>仅 .xlsx，最大 2 MB、2,000 行房间。请勿包含住客个人资料。</small></label><el-button native-type="submit" type="primary" :disabled="!file" :loading="mutation.busy.value">校验文件</el-button></fieldset></form>
    </section>
    <section v-if="preview" class="inventory-panel import-preview"><h2>2. 核对预览</h2><p>共 {{ preview.rows.length }} 行 · {{ preview.errors.length }} 处错误</p>
      <div v-if="preview.errors.length" class="outcome-notice rejected" role="alert"><h3>请修正文件后重新校验</h3><ul><li v-for="(error, index) in preview.errors" :key="index">第 {{ error.rowNumber }} 行 · {{ error.column }}：{{ error.message }} <small>（{{ error.code }}）</small></li></ul></div>
      <div class="table-scroll" tabindex="0" aria-label="导入房间预览"><table><thead><tr><th>行号</th><th>楼栋 / 楼层</th><th>房号</th><th>房型</th><th>用途</th><th>床数</th></tr></thead><tbody><tr v-for="row in displayedRows" :key="row.rowNumber"><td>{{ row.rowNumber }}</td><td>{{ row.buildingName }} / {{ row.floorName }}</td><td>{{ row.number }}</td><td>{{ row.roomTypeName || '无' }}</td><td>{{ row.kind === 'GUEST' ? '客房' : '辅助房' }}</td><td>{{ row.kind === 'UTILITY' ? '—' : row.bedCount ?? '房型默认' }}</td></tr></tbody></table></div>
      <div v-if="preview.rows.length > 50" class="form-actions"><el-button :disabled="page === 0" @click="page--">上一页</el-button><span>第 {{ page + 1 }} 页</span><el-button :disabled="(page + 1) * 50 >= preview.rows.length" @click="page++">下一页</el-button></div>
      <template v-if="preview.canCommit && !preview.errors.length"><p class="success-notice">校验通过。确认时会重新检查目录版本与重复房号；如有变化，请重新校验。</p><p class="muted">本次校验有效至 {{ new Date(preview.expiresAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) }}（北京时间）。</p><el-button type="primary" :disabled="mutation.blocked.value" @click="commit">确认导入</el-button></template>
    </section>
  </section>
</template>
