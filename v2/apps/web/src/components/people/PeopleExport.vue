<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, useId } from 'vue';
import { PersonalExportInputSchema, PersonalExportResponseSchema, type PersonalExportResponse } from '@hms/contracts';
import { useSession } from '../../stores/session';
import { usePeopleOperation } from '../../people/api';
import { downloadPeople } from '../../people/download';
import { saveReportBlob } from '../../reports/download';
import { toFailure, type RequestFailure } from '../../api';
import OutcomeNotice from '../OutcomeNotice.vue';
import ProtectedOperationNotice from '../ProtectedOperationNotice.vue';
const props = withDefaults(defineProps<{ personIds: string[]; compact?: boolean }>(), { compact: false });
const expanded = ref(false), formId = useId();
const session = useSession(), epoch = session.epoch, reason = ref(''), full = ref(false), downloading = ref(false), failure = shallowRef<RequestFailure | null>(null), metadata = shallowRef<PersonalExportResponse | null>(null);
let alive = true; const controller = new AbortController();
const allowed = computed(() => alive && session.epoch === epoch && session.has('people.export'));
const operation = usePeopleOperation('export', async body => { if (allowed.value) { metadata.value=PersonalExportResponseSchema.parse(body); reason.value=''; operation.success.value='导出已生成，请点击下载。'; } });
async function create() { const parsed=PersonalExportInputSchema.safeParse({personIds:props.personIds,includeFullDocument:full.value,reason:reason.value}); if(!allowed.value||!parsed.success)return; metadata.value=null; await operation.run('/api/people/exports',parsed.data,PersonalExportResponseSchema); }
async function download() { if (!allowed.value||!metadata.value||downloading.value)return; downloading.value=true; failure.value=null; try{ await downloadPeople(metadata.value,()=>allowed.value,saveReportBlob,controller.signal); }catch(error:unknown){ if(allowed.value){failure.value=toFailure(error);if([401,403].includes(failure.value.httpStatus??0))await session.refresh();}}finally{downloading.value=false;} }
onScopeDispose(()=>{alive=false;controller.abort();metadata.value=null;reason.value='';});
</script>
<template>
  <section v-if="session.has('people.export')" :class="compact ? 'people-export-compact' : 'inventory-panel'">
    <h2 v-if="!compact">导出选中客档</h2>
    <p v-if="!compact" class="muted">仅管理员可导出。默认打码；完整证件导出须明确选择并填写用途，生成和下载都会核对当前权限。</p>
    <div v-if="compact" v-show="personIds.length > 0 || expanded || metadata || operation.blocked.value" class="export-toolbar">
      <span>已选 {{ personIds.length }} 人</span>
      <el-button :aria-expanded="expanded" :aria-controls="formId" @click="expanded = !expanded">{{ expanded ? '收起导出' : '导出' }}</el-button>
      <span class="muted">重新查询或加载更多会清空选择，请在加载前完成导出。</span>
    </div>
    <ProtectedOperationNotice :operation="operation" />
    <OutcomeNotice v-if="failure" :failure="failure" />
    <div :id="formId" v-show="!compact || expanded">
      <p v-if="compact" class="muted">仅管理员可导出。默认打码；完整证件导出须明确选择并填写用途，生成和下载都会核对当前权限。</p>
      <form @submit.prevent="create">
        <fieldset :disabled="operation.blocked.value">
          <legend>已选 {{ personIds.length }} 人</legend>
          <label class="checkbox-label"><input v-model="full" type="checkbox" />包含完整证件号码</label>
          <label>导出用途<input v-model="reason" required maxlength="500" autocomplete="off" /></label>
          <el-button native-type="submit" :disabled="personIds.length===0||!reason.trim()">生成客档导出</el-button>
        </fieldset>
      </form>
    </div>
    <template v-if="metadata">
      <p>本次文件含 {{ metadata.count }} 份客档，按生成时的选择导出。{{ metadata.includeFullDocument ? '包含完整证件，请按填写用途保管。' : '证件已打码。' }}</p>
      <el-button :loading="downloading" @click="download">下载客档文件</el-button>
    </template>
  </section>
</template>
<style scoped>
.people-export-compact { min-width: 0; margin-bottom: var(--space-2); }
.export-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); }
.export-toolbar .el-button { margin-left: 0; }
</style>
