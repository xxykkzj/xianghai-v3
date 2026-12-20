<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import {
  LedgerImportCommitSchema, LedgerImportErrorSchema, LedgerImportMaxRows, LedgerImportPreviewSchema,
  LedgerImportResultSchema, UploadFileSchema, type LedgerImportPreview,
} from '@hms/contracts';
import { request, RequestFailure, toFailure } from '../api';
import MutationNotice from '../components/MutationNotice.vue';
import PageHeader from '../components/ui/PageHeader.vue';
import { uploadBody, useMutation } from '../inventory/mutation';
import { useSession } from '../stores/session';

type Row = LedgerImportPreview['rows'][number];
const session = useSession();
const file = shallowRef<File>();
const preview = shallowRef<LedgerImportPreview>();
const previewing = ref(false);
const page = ref(0);
const pageSize = 30;
const selectedRooms = ref<Record<number, string[]>>({});
const selectedRows = ref(new Set<number>());
const purposeLabels = { VISITOR: '访客', GUEST: '宾客卡', GUEST_AND_LEADER: '宾客卡+班主任卡' };
const mutation = useMutation('ledger-import', {
  commit: { schema: LedgerImportResultSchema, path: /^\/api\/card-batches\/imports\/[a-f\d-]+\/commit$/u },
}, async (_operation, value) => {
  const result = LedgerImportResultSchema.parse(value);
  mutation.success.value = `已导入 ${result.imported} 行，重复 ${result.duplicates} 行，跳过 ${result.skipped} 行。`;
  preview.value = undefined;
});
const disabled = computed(() => previewing.value || mutation.blocked.value);
const rows = computed(() => preview.value?.rows.slice(page.value * pageSize, (page.value + 1) * pageSize) ?? []);
const selected = computed(() => preview.value?.rows.flatMap(row => selectedRows.value.has(row.rowNumber)
  ? [{ rowNumber: row.rowNumber, roomIds: selectedRooms.value[row.rowNumber] ?? [] }] : []) ?? []);
const errors = computed(() => {
  const issues = mutation.failure.value?.details?.['errors'];
  return Array.isArray(issues) ? issues.flatMap(issue => {
    const parsed = LedgerImportErrorSchema.safeParse(issue);
    return parsed.success ? [parsed.data] : [];
  }) : [];
});

function choose(event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return;
  file.value = event.target.files?.[0];
  preview.value = undefined;
  mutation.success.value = '';
  mutation.failure.value = null;
}

async function loadPreview() {
  const csrfToken = session.session?.csrfToken;
  if (!file.value || !csrfToken || disabled.value) return;
  previewing.value = true;
  preview.value = undefined;
  mutation.success.value = '';
  mutation.failure.value = null;
  try {
    const body = UploadFileSchema.parse(await uploadBody(file.value, 2 * 1024 * 1024));
    const result = await request('/api/card-batches/imports/preview', LedgerImportPreviewSchema, {
      method: 'POST', body, csrfToken, idempotencyKey: crypto.randomUUID(),
    });
    page.value = 0;
    selectedRows.value = new Set(result.rows.filter(row => row.data && !row.hidden && row.match !== 'duplicate')
      .map(row => row.rowNumber));
    selectedRooms.value = {};
    preview.value = result;
  } catch (error) { mutation.failure.value = toFailure(error); }
  finally { previewing.value = false; }
}

function selectRoom(row: Row, roomNumber: string, roomId: string, event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return;
  const candidates = new Set(row.rooms.filter(room => room.roomNumber === roomNumber)
    .flatMap(room => room.candidates.map(candidate => candidate.roomId)));
  const others = (selectedRooms.value[row.rowNumber] ?? []).filter(id => !candidates.has(id));
  selectedRooms.value[row.rowNumber] = event.target.checked ? [...others, roomId] : others;
}

async function commit() {
  if (!preview.value || disabled.value || !selected.value.length) return;
  const parsed = LedgerImportCommitSchema.safeParse({ rows: selected.value });
  if (!parsed.success) {
    mutation.failure.value = new RequestFailure('rejected', 'VALIDATION_ERROR', '请核对选择。每行最多可关联 500 间房。');
    return;
  }
  await mutation.submit('commit', `/api/card-batches/imports/${preview.value.previewId}/commit`, parsed.data);
}
</script>

<template>
  <section>
    <PageHeader title="导入旧房卡汇总" description="核对历史记录后，逐行勾选要关联的房间。导入不占房。" />
    <MutationNotice :mutation="mutation" />
    <form class="inventory-panel" @submit.prevent="loadPreview">
      <fieldset :disabled="disabled">
        <label class="file-field">Excel 文件
          <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" @change="choose" />
        </label>
        <p class="muted">表头在第 2 行。文件最大 2 MB，每批最多 {{ LedgerImportMaxRows }} 行。</p>
        <el-button type="primary" native-type="submit" :disabled="!file" :loading="previewing">预览</el-button>
      </fieldset>
    </form>
    <ul v-if="errors.length" role="alert">
      <li v-for="(error, index) in errors" :key="index">{{ error.rowNumber ? `第 ${error.rowNumber} 行 · ` : '' }}{{ error.column }} · {{ error.message }}</li>
    </ul>
    <section v-if="preview" class="inventory-panel">
      <h2>核对预览</h2>
      <p>共 {{ preview.rows.length }} 行，准备导入 {{ selected.length }} 行。预览有效期为 30 分钟。</p>
      <ul v-if="preview.errors.length" role="alert">
        <li v-for="(error, index) in preview.errors" :key="index">{{ error.rowNumber ? `第 ${error.rowNumber} 行 · ` : '' }}{{ error.column }} · {{ error.message }}</li>
      </ul>
      <div v-if="rows.length" class="table-scroll" tabindex="0" aria-label="房卡导入预览">
        <table>
          <thead><tr><th>行号</th><th>领卡记录</th><th>原备注</th><th>房号候选</th><th>导入</th></tr></thead>
          <tbody>
            <tr v-for="row in rows" :key="row.rowNumber">
              <th scope="row">{{ row.rowNumber }}<div v-if="row.hidden" class="muted">隐藏行</div></th>
              <td v-if="row.data">
                <strong>{{ row.data.recipientName }}</strong><span v-if="row.data.teamName"> · {{ row.data.teamName }}</span>
                <div>{{ purposeLabels[row.data.purpose] }} · {{ row.data.cardCount }} 张 · 人数未登记</div>
                <div>制卡 {{ row.data.issuedOn }}<span v-if="row.data.issuerName"> · {{ row.data.issuerName }}</span></div>
                <div>到期 {{ row.data.expiresOn }} · {{ row.data.needsReview ? '在用，待核对' : '已收回' }}</div>
                <div v-if="row.match === 'duplicate'">已导入</div>
                <div v-else-if="row.match === 'similar'">与已导入行相似</div>
              </td>
              <td v-else>有错误</td>
              <td class="remarks">{{ row.data?.remarks || '—' }}</td>
              <td>
                <span v-if="!row.rooms.length">—</span>
                <div v-for="(room, index) in row.rooms" :key="index">
                  <span v-if="room.state === 'withdrawn'"><s>{{ room.text }}</s>（已撤）</span>
                  <span v-else-if="room.state === 'unrecognized'">{{ room.text }}（未识别）</span>
                  <template v-else>
                    <label v-for="candidate in room.candidates" :key="candidate.roomId" class="room-option">
                      <input type="checkbox" :disabled="disabled || !selectedRows.has(row.rowNumber)"
                        :checked="selectedRooms[row.rowNumber]?.includes(candidate.roomId) ?? false"
                        :aria-label="`第 ${row.rowNumber} 行关联 ${candidate.buildingName} ${room.text}`"
                        @change="selectRoom(row, room.roomNumber, candidate.roomId, $event)" />
                      {{ candidate.buildingName }} · {{ room.text }}
                    </label>
                  </template>
                </div>
              </td>
              <td v-if="row.data">
                <input v-model="selectedRows" type="checkbox" :value="row.rowNumber" :disabled="disabled" :aria-label="`导入第 ${row.rowNumber} 行`" />
              </td>
              <td v-else>已跳过</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="preview.rows.length > pageSize" class="form-actions">
        <el-button :disabled="page === 0" @click="page--">上一页</el-button>
        <span>第 {{ page + 1 }} 页</span>
        <el-button :disabled="(page + 1) * pageSize >= preview.rows.length" @click="page++">下一页</el-button>
      </div>
      <div v-if="preview.rows.length" class="form-actions">
        <el-button type="primary" :disabled="disabled || !selected.length" @click="commit">确认导入 {{ selected.length }} 行</el-button>
      </div>
    </section>
  </section>
</template>

<style scoped>
.file-field, .room-option { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
.remarks { white-space: pre-wrap; overflow-wrap: anywhere; min-width: 7rem; max-width: 18rem; }
td, th { vertical-align: top; }
</style>
