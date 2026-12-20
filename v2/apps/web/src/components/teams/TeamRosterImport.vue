<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { TeamRosterImportPreviewResponseSchema, TeamRosterImportCommitResponseSchema, type DraftResponseSchema } from '@hms/contracts';
import { request, RequestFailure, toFailure } from '../../api';
import { useSession } from '../../stores/session';
import { useProtectedOperation } from '../../reservations/operation';
import OutcomeNotice from '../OutcomeNotice.vue';
import ProtectedOperationNotice from '../ProtectedOperationNotice.vue';
const props=defineProps<{draftId:string;draftVersion:number;saved:boolean;disabled:boolean}>();
const emit=defineEmits<{locked:[value:boolean];saved:[value:ReturnType<typeof DraftResponseSchema.parse>]}>();
const session=useSession();const preview=shallowRef<ReturnType<typeof TeamRosterImportPreviewResponseSchema.parse>|null>(null);
const file=shallowRef<File|null>(null);const failure=shallowRef<RequestFailure|null>(null);const loading=ref(false);const page=ref(1);const batchId=ref<string|null>(null);let alive=true;let readEpoch=0;const controller=new AbortController();
const pointerKey=`hms:team-import:${session.session?.staff.id}:${props.draftId}`;
function storePointer(id:string|null){try{if(id)localStorage.setItem(pointerKey,id);else localStorage.removeItem(pointerKey);batchId.value=id;}catch{throw new RequestFailure('rejected','RECOVERY_UNAVAILABLE','无法保存导入核对编号，尚未开始新提交，请恢复浏览器存储后再试。');}}
function applyPreview(body:unknown){++readEpoch;loading.value=false;preview.value=TeamRosterImportPreviewResponseSchema.parse(body);page.value=1;file.value=null;failure.value=null;}
const upload=useProtectedOperation(`team-import-preview:${props.draftId}`,async body=>{applyPreview(body);upload.success.value='名单预检已完成，请核对每行后追加到草稿。';});
const commit=useProtectedOperation(`team-import-commit:${props.draftId}`,async body=>{const result=TeamRosterImportCommitResponseSchema.parse(body);++readEpoch;controller.abort();loading.value=false;emit('saved',{draft:result.draft});preview.value=null;file.value=null;storePointer(null);commit.success.value=`已追加 ${result.importedMemberIds.length} 人到受保护草稿。`;});
const recoveryHelp=computed(()=>preview.value?.errors.some(item=>['IMPORT_EXPIRED','IMPORT_STALE'].includes(item.code))||[failure.value,upload.failure.value,commit.failure.value].some(item=>item&&['IMPORT_EXPIRED','IMPORT_DUPLICATE_BATCH','IMPORT_STALE'].includes(item.code)));
const locked=computed(()=>loading.value||upload.blocked.value||commit.blocked.value||preview.value!==null);
watch(locked,value=>emit('locked',value),{immediate:true});
const visibleRows=computed(()=>preview.value?.rows.slice((page.value-1)*25,page.value*25)??[]);const pageCount=computed(()=>Math.max(1,Math.ceil((preview.value?.rows.length??0)/25)));
function choose(event:Event){const input=event.target as HTMLInputElement;file.value=input.files?.[0]??null;failure.value=null;}
async function inspect(){if(!file.value||!props.saved||props.disabled||locked.value)return;loading.value=true;failure.value=null;try{const chosen=file.value;if(chosen.size>2*1024*1024||!/\.xlsx$/iu.test(chosen.name))throw new RequestFailure('rejected','IMPORT_INVALID','请选择不超过 2 MiB 的 .xlsx 名单文件。');const id=crypto.randomUUID();storePointer(id);const bytes=new Uint8Array(await chosen.arrayBuffer());if(!alive)return;let binary='';for(const byte of bytes)binary+=String.fromCharCode(byte);await upload.run(`/api/team-roster-imports/${id}`,{draftId:props.draftId,expectedDraftVersion:props.draftVersion,filename:chosen.name,contentBase64:btoa(binary)},TeamRosterImportPreviewResponseSchema,'PUT');}catch(error:unknown){if(alive)failure.value=toFailure(error);}finally{loading.value=false;}}
async function confirm(){const value=preview.value;if(!value||!value.canCommit||props.disabled||upload.blocked.value||commit.blocked.value)return;await commit.run(`/api/team-roster-imports/${value.batchId}/commit`,{expectedBatchVersion:value.version,expectedDraftVersion:value.draftVersion},TeamRosterImportCommitResponseSchema);}
function discard(){if(upload.blocked.value||commit.blocked.value||loading.value)return;try{++readEpoch;controller.abort();storePointer(null);preview.value=null;file.value=null;failure.value=null;}catch(error:unknown){failure.value=toFailure(error);}}
function showRow(rowNumber:number){const index=preview.value?.rows.findIndex(row=>row.rowNumber===rowNumber)??-1;if(index>=0)page.value=Math.floor(index/25)+1;}
onMounted(async()=>{const current=++readEpoch;try{const pointer=localStorage.getItem(pointerKey);if(pointer){if(!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(pointer))throw new Error('Invalid pointer');batchId.value=pointer;loading.value=true;const data=await request(`/api/team-roster-imports/${pointer}`,TeamRosterImportPreviewResponseSchema,{signal:controller.signal});if(alive&&current===readEpoch)applyPreview(data);}}catch(error:unknown){if(alive&&current===readEpoch)failure.value=toFailure(error);}finally{if(current===readEpoch)loading.value=false;}});
onBeforeUnmount(()=>{alive=false;++readEpoch;controller.abort();file.value=null;});
</script>
<template>
  <section class="inventory-panel team-import" data-testid="team-roster-import">
    <div class="roster-heading"><h2>Excel 团队名单</h2><a href="/api/team-roster-imports/template" class="text-link" download>下载四列名单模板</a></div>
    <p>模板为姓名、性别、身份证号、联系电话四列，每行一人，最多 500 人。证件与电话选填；填写证件时请使用文本格式。导入只追加，不替换已有名单。</p>
    <ProtectedOperationNotice :operation="upload"/><ProtectedOperationNotice :operation="commit"/><OutcomeNotice v-if="failure" :failure="failure"/>
    <p v-if="recoveryHelp" class="verification-note">请先结束本次预检，再点击保存草稿（即使内容未变），取得新版本后重新选择文件预检。不要直接重复上传旧批次；名单不会因此重复追加。</p>
    <p v-if="!saved" class="verification-note">请先保存当前草稿，再导入名单。</p>
    <p v-if="locked" class="verification-note">正在核对导入批次，草稿编辑与自动保存已暂停。确认追加或结束本次预检后再继续编辑。</p>
    <fieldset :disabled="disabled||locked"><label>团队 Excel 文件<input type="file" accept=".xlsx" @change="choose"/></label><el-button type="primary" :disabled="!file||!saved" @click="inspect">预检团队名单</el-button></fieldset>
    <template v-if="preview"><p v-if="preview.state === 'IMPORTED'" class="verification-note">此批次已追加到草稿。若上次响应未收到，请用原请求核对；也可结束本次预检查看已保存名单。</p><div data-testid="team-import-summary" class="verification-note">共 {{preview.counts.totalRows}} 行 · 有效 {{preview.counts.validRows}} 行 · 错误 {{preview.counts.errorRows}} 行；男众 {{preview.counts.male}}，女众 {{preview.counts.female}}，性别待核对 {{preview.counts.unknownGender}}。预检不会建立订单或安排房间。</div>
      <ul v-if="preview.errors.length" class="import-errors roster-warning-list" role="alert"><li v-for="(error,index) in preview.errors" :key="index"><button type="button" class="text-link" @click="showRow(error.rowNumber)">第 {{error.rowNumber}} 行 · {{error.column}}</button>：{{error.message}}<span v-if="error.relatedRowNumbers.length">（关联第 {{error.relatedRowNumbers.join('、')}} 行）</span></li></ul>
      <ul v-if="preview.warnings.length" class="verification-note roster-warning-list"><li v-for="(warning,index) in preview.warnings" :key="index">第 {{warning.rowNumber}} 行：{{warning.message}}<span v-if="warning.reservationReference"> · 订单 {{warning.reservationReference}}</span></li></ul>
      <div class="table-scroll"><table><thead><tr><th>Excel 行</th><th>姓名</th><th>性别</th><th>证件</th><th>电话</th></tr></thead><tbody><tr v-for="row in visibleRows" :key="row.memberId"><td>{{row.rowNumber}}</td><td>{{row.name||'待修正'}}</td><td>{{row.gender==='MALE'?'男众':row.gender==='FEMALE'?'女众':'待核对'}}</td><td>{{row.document.protected?row.document.masked:'未登记'}}</td><td>{{row.phone||'未登记'}}</td></tr></tbody></table></div>
      <div v-if="pageCount>1" class="form-actions"><el-button :disabled="page===1" @click="page--">上一页预检</el-button><span>第 {{page}} / {{pageCount}} 页</span><el-button :disabled="page===pageCount" @click="page++">下一页预检</el-button></div>
      <div class="form-actions"><el-button type="primary" :disabled="disabled||(!preview.canCommit||preview.state==='IMPORTED')||upload.blocked.value||commit.blocked.value" @click="confirm">确认追加名单</el-button><el-button :disabled="upload.blocked.value||commit.blocked.value||loading" @click="discard">结束本次预检</el-button></div>
      <p v-if="preview.errors.length" class="muted">全部错误修正前不会追加任何人。请结束预检，在原 Excel 修正后重新选择文件；无证件者可以明确留空。</p>
    </template>
    <el-button v-else-if="batchId&&!upload.blocked.value&&!commit.blocked.value&&!loading" @click="discard">结束本次预检</el-button>
  </section>
</template>
