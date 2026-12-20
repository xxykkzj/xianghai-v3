<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from 'vue';
import { rememberWalkIn } from '../reservations/walk-in-notice';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { DraftResponseSchema, ReservationResponseSchema, SaveReservationDraftSchema, type DraftMemberInput, type ProtectedDocument, type ReservationDraftInput, type AllocationPlacement } from '@hms/contracts';
import { request, RequestFailure, toFailure, type RequestFailure as Failure } from '../api';
import { useSession } from '../stores/session';
import { todayInShanghai } from '../inventory/presentation';
import { useProtectedOperation } from '../reservations/operation';
import { useCardRiskConfirmation } from '../stays/card-risk';
import CardRiskConfirmationPanel from '../components/stays/CardRiskConfirmationPanel.vue';
import { documentLabel } from '../reservations/presentation';
import { fieldLabel } from '../reservations/field-labels';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
import OutcomeNotice from '../components/OutcomeNotice.vue';
import AllocationEditor from '../components/AllocationEditor.vue';
import TeamMetadataForm from '../components/teams/TeamMetadataForm.vue';
import TeamRosterImport from '../components/teams/TeamRosterImport.vue';
const route = useRoute(); const router = useRouter(); const session = useSession();
const draftId = String(route.params['draftId']); const version = ref(0); const reservationId = ref<string | null>(null); const reservationVersion = ref<number | null>(null);
const tomorrow = new Date(`${todayInShanghai()}T00:00:00Z`); tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
const payload = reactive<ReservationDraftInput>({ source: route.query['team'] === '1' ? 'TEAM' : 'FRONT_DESK', mode: 'PERSON', team: null, during: { from: todayInShanghai(), to: tomorrow.toISOString().slice(0, 10) }, contact: null, referrer: null, remarks: '', members: [] });
const contactName = ref(''); const contactPhone = ref(''); const referrer = ref(''); const bulk = ref(''); const page = ref(1);
const documentViews = reactive<Record<string, ProtectedDocument>>({});
const importLocked = ref(false);
const teamHistory = ref<'UNCHECKED' | 'NEVER_STAYED' | 'STAYED'>('UNCHECKED');
const teamDatesLocked = computed(() => !!reservationId.value && payload.source === 'TEAM' && teamHistory.value !== 'NEVER_STAYED');
let historySequence = 0; let historyController: AbortController | null = null;
const dirty = ref(false); const loading = ref(false); const failure = shallowRef<Failure | null>(null); const walkIn = ref(false); const placements = ref<AllocationPlacement[]>([]);
const visibleMembers = computed(() => payload.members.slice((page.value - 1) * 25, page.value * 25));
const pageCount = computed(() => Math.max(1, Math.ceil(payload.members.length / 25)));
const saved = computed(() => version.value > 0 && !dirty.value);
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let navigating = false; let readSequence = 0; let readController: AbortController | null = null;
const operation = useProtectedOperation(`draft-write:${draftId}`, async (body) => {
  ++readSequence; readController?.abort(); loading.value = false;
  const result = DraftResponseSchema.safeParse(body);
  if (result.success) { await applyDraft(result.data); operation.success.value = '草稿已保存。证件已受保护，刷新后可继续。'; return; }
  throw new Error('Unexpected draft receipt');
});
const commitOperation = useProtectedOperation(`draft-commit:${draftId}`, async (body) => {
  const response = ReservationResponseSchema.parse(body);
  const reservation = response.reservation;
  if(response.walkInSummary)rememberWalkIn(reservation.id,session.epoch,response.walkInSummary);
  navigating = true; dirty.value = false;
  await router.replace(`/reservations/${reservation.id}`);
});
const cardRisk = useCardRiskConfirmation(commitOperation);
const ownWritesBlocked = computed(() => operation.blocked.value || commitOperation.blocked.value || cardRisk.pending.value !== null);
const writesBlocked = computed(() => ownWritesBlocked.value || importLocked.value);
function setImportLock(value:boolean) { importLocked.value = value; if(value) cancelAutosave(); }
async function applyImported(data:ReturnType<typeof DraftResponseSchema.parse>) { cancelAutosave(); ++readSequence; readController?.abort(); await applyDraft(data); page.value = 1; }
async function applyDraft(data: ReturnType<typeof DraftResponseSchema.parse>) {
  if (data.draft.reservationId !== null && data.draft.reservationVersion === null && !operation.pendingKey.value && !commitOperation.pendingKey.value) {
    navigating = true; dirty.value = false; await router.replace(`/reservations/${data.draft.reservationId}`); return;
  }
  version.value = data.draft.version; reservationId.value = data.draft.reservationId; reservationVersion.value = data.draft.reservationVersion;
  const view = data.draft.payload;
  Object.assign(payload, { ...view, members: view.members.map((member) => { documentViews[member.id] = member.document; return { ...member, document: { action: 'KEEP' as const } }; }) });
  contactName.value = view.contact?.name ?? ''; contactPhone.value = view.contact?.phone ?? ''; referrer.value = view.referrer ?? '';
  dirty.value = false; bulk.value = ''; failure.value = null;
  if (data.draft.reservationId && view.source === 'TEAM') await loadTeamHistory(data.draft.reservationId);
}
async function loadTeamHistory(id: string) {
  const sequence = ++historySequence; historyController?.abort(); historyController = new AbortController();
  teamHistory.value = 'UNCHECKED'; failure.value = null;
  try {
    const { reservation } = await request(`/api/reservations/${id}`, ReservationResponseSchema, { signal: historyController.signal });
    if (sequence !== historySequence || reservationId.value !== id) return;
    // Detail supplies complete history; a released or capacity-retained stay can still have actual use.
    teamHistory.value = reservation.stays.some(stay => stay.actualCheckInAt !== null || (stay.occupants ?? []).some(occupant => occupant.actualCheckInAt !== null)) ? 'STAYED' : 'NEVER_STAYED';
    // Never replace the protected draft's reservationVersion with this newer read.
  } catch (error: unknown) { if (sequence === historySequence) failure.value = toFailure(error); }
}
async function load() {
  const sequence = ++readSequence; readController?.abort(); readController = new AbortController();
  loading.value = true; failure.value = null;
  try { const data = await request(`/api/reservation-drafts/${draftId}`, DraftResponseSchema, { signal: readController.signal }); if (sequence === readSequence) await applyDraft(data); }
  catch (error: unknown) { const problem = toFailure(error); if (sequence === readSequence && problem.httpStatus !== 404) failure.value = problem; }
  finally { if (sequence === readSequence) loading.value = false; }
}
function cancelAutosave() { if (saveTimer !== null) clearTimeout(saveTimer); saveTimer = null; }
function edit() {
  if (importLocked.value) return;
  dirty.value = true; operation.success.value = ''; cancelAutosave();
  saveTimer = setTimeout(() => { saveTimer = null; if (dirty.value && !writesBlocked.value && !loading.value) void save(); }, 1500);
}
function editBulk() { dirty.value = true; operation.success.value = ''; cancelAutosave(); }
function newMember(name = '', gender: DraftMemberInput['gender'] = null, phone: string | null = null): DraftMemberInput {
  return { id: crypto.randomUUID(), personId: null, name, gender, phone, document: { action: 'CLEAR' } };
}
function addMember() { if (payload.members.length >= 500) return; payload.members.push(newMember()); page.value = pageCount.value; edit(); }
function addBulk() {
  const lines = bulk.value.split(/\r?\n/).filter((line) => line.trim());
  if (lines.length + payload.members.length > 500) { failure.value = new RequestFailure('rejected', 'ROSTER_LIMIT', '名单最多 500 人，尚未加入，请分批核对。'); return; }
  const added: DraftMemberInput[] = [];
  for (const [index, line] of lines.entries()) {
    const [name = '', gender = '', phone = ''] = line.split('\t');
    if (!name.trim() || (gender && !['男', '男众', '女', '女众'].includes(gender.trim())) || line.split('\t').length > 3) {
      failure.value = new RequestFailure('rejected', 'ROSTER_INVALID', `第 ${index + 1} 行请按姓名、男或女、电话排列，以制表符分隔。证件请在名单专用字段填写。`); return;
    }
    added.push(newMember(name.trim(), !gender ? null : gender.trim().startsWith('男') ? 'MALE' : 'FEMALE', phone.trim() || null));
  }
  payload.members.push(...added); bulk.value = ''; failure.value = null; page.value = 1; edit();
}
function changeDocument(member: DraftMemberInput, event: Event) {
  const action = (event.target as HTMLSelectElement).value;
  member.document = action === 'SET' ? { action: 'SET', type: 'CN_ID', number: '' } : { action: action === 'KEEP' ? 'KEEP' : 'CLEAR' };
  edit();
}
async function save(reenter = false) {
  if (importLocked.value) return;
  cancelAutosave(); failure.value = null;
  if (payload.source === 'TEAM' && (!payload.team?.name.trim() || !payload.team.categoryId)) { failure.value = new RequestFailure('rejected', 'VALIDATION_ERROR', '请填写团队名称并选择团队类别。'); return; }
  if (bulk.value.trim()) { addBulk(); if (bulk.value.trim()) return; }
  const parsed = SaveReservationDraftSchema.safeParse({ expectedVersion: version.value, payload: { ...payload, contact: contactName.value.trim() || contactPhone.value.trim() ? { name: contactName.value, phone: contactPhone.value || null } : null, referrer: referrer.value || null } });
  if (!parsed.success) { failure.value = new RequestFailure('rejected', 'VALIDATION_ERROR', parsed.error.issues.map((issue) => `${fieldLabel(issue.path.join('.'))}：${issue.message}`).join('；')); return; }
  if (reenter) await operation.retryDraft(`/api/reservation-drafts/${draftId}`, parsed.data, DraftResponseSchema);
  else await operation.run(`/api/reservation-drafts/${draftId}`, parsed.data, DraftResponseSchema, 'PUT');
}
async function submit() {
  if (writesBlocked.value || !saved.value || !payload.members.length) return;
  if (walkIn.value && !reservationId.value) {
    await cardRisk.run('WALK_IN', '/api/walk-ins', { draftId, draftVersion: version.value, placements: placements.value }, ReservationResponseSchema); return;
  }
  await commitOperation.run(reservationId.value ? `/api/reservations/${reservationId.value}${payload.source === 'TEAM' ? '/team-roster' : ''}` : '/api/reservations', { draftId, draftVersion: version.value, ...(reservationId.value ? { expectedVersion: reservationVersion.value } : {}) }, ReservationResponseSchema, reservationId.value ? 'PUT' : 'POST');
}
function beforeUnload(event: BeforeUnloadEvent) { if (dirty.value) { event.preventDefault(); event.returnValue = ''; } }
onBeforeRouteLeave(() => { if (dirty.value && !navigating) { failure.value = new RequestFailure('rejected', 'DRAFT_UNSAVED', '名单尚有未保存修改，请先保存草稿，再离开此页。'); return false; } return true; });
onMounted(async () => {
  window.addEventListener('beforeunload', beforeUnload);
  await load();
  try { localStorage.setItem(`hms:reservation-draft:${session.session?.staff.id}`, draftId); } catch { failure.value = new RequestFailure('rejected', 'RECOVERY_STORAGE_FULL', '无法保存草稿快捷入口，请保留当前页面地址；每次提交仍须先保存操作核对编号。'); }
});
onBeforeUnmount(() => { cancelAutosave(); ++readSequence; readController?.abort(); ++historySequence; historyController?.abort(); window.removeEventListener('beforeunload', beforeUnload); payload.members.length = 0; bulk.value = ''; });
</script>
<template>
  <section class="reservation-draft">
    <PageHeader :title="reservationId ? '修改预订名单' : '新建预订'" description="先保存名单，再安排房间；浏览器仅保存核对编号。" help="名单可以暂不分房。证件选填，姓名和电话请分别填写；停止编辑后自动保存草稿，也可手动保存。浏览器只保存核对编号。"><template #actions><RouterLink to="/reservations" class="text-link">返回预订列表</RouterLink></template></PageHeader>

    <ProtectedOperationNotice :operation="operation" /><ProtectedOperationNotice :operation="cardRisk.noticeOperation" />
    <CardRiskConfirmationPanel v-if="cardRisk.pending.value" :key="cardRisk.pending.value.snapshot" :risk="cardRisk.pending.value" :confirmed="cardRisk.confirmed.value" :stale="cardRisk.stale.value" :request-id="cardRisk.requestId.value" :disabled="commitOperation.blocked.value" @update:confirmed="cardRisk.confirmed.value = $event" @confirm="cardRisk.confirm" @cancel="cardRisk.cancel" /><OutcomeNotice v-if="failure" :failure="failure" />
    <p v-if="dirty" class="verification-note" role="status">有未保存修改。请保存草稿后再刷新或离开。</p>
    <section v-if="operation.canReenterDraft.value" class="verification-note"><p>尚未找到原操作回执。这里显示的是服务端已保存的版本，未保护保存的内容需要重新填写。提交继续使用原操作编号；若原请求已经处理，会要求核对而不会再建一份。</p><el-button :disabled="loading" @click="save(true)">用原编号提交重新填写的草稿</el-button></section>
    <p v-if="operation.pendingKey.value" class="identifier">操作核对编号 {{ operation.pendingKey.value }}</p>
    <TeamRosterImport v-if="payload.source === 'TEAM'" :draft-id="draftId" :draft-version="version" :saved="saved" :disabled="ownWritesBlocked || loading" @locked="setImportLock" @saved="applyImported"/>
    <form class="inventory-form reservation-form" @input="edit" @change="edit" @submit.prevent="save(false)">
      <fieldset :disabled="loading || (writesBlocked && !operation.canReenterDraft.value)"><legend>来寺安排</legend><div class="reservation-fields">
        <label>预订来源<select v-model="payload.source" :disabled="!!reservationId"><option value="FRONT_DESK">前台预约</option><option value="WALK_IN">散客</option><option value="TEAM">团队</option><option value="DINGTALK">钉钉审批</option></select></label>
        <TeamMetadataForm v-if="payload.source === 'TEAM'" v-model:team="payload.team" v-model:mode="payload.mode" :locked="!!reservationId"/>
        <label>联系人<input v-model="contactName" maxlength="100" autocomplete="off" /></label><label>联系电话<input v-model="contactPhone" maxlength="40" autocomplete="off" /></label><label>推荐人<input v-model="referrer" maxlength="100" autocomplete="off" /></label>
        <label>计划到达<input v-model="payload.during.from" type="date" required :disabled="teamDatesLocked" /></label><label>计划离开<input v-model="payload.during.to" type="date" required :disabled="teamDatesLocked" /></label>
        <div v-if="reservationId && payload.source === 'TEAM'" data-testid="team-date-policy" class="span-full verification-note">
          <p v-if="teamHistory === 'NEVER_STAYED'">首次入住前可以调整整单日期。改期会释放原待入住分房并保留为“已替换”历史，需要重新分房；有未收回的房卡时，请先处理原卡。</p>
          <p v-else-if="teamHistory === 'STAYED'">本订单已有实际入住历史，整单日期已锁定；请在原订单按房间办理续住或其他住宿调整。</p>
          <p v-else>尚未确认入住历史，整单日期暂时锁定。请重新核对后再修改。</p>
          <div class="form-actions"><el-button v-if="teamHistory === 'UNCHECKED'" :disabled="loading || writesBlocked" @click="loadTeamHistory(reservationId)">重新核对入住历史</el-button><RouterLink :to="`/reservations/${reservationId}`" class="text-link">查看原订单与房卡</RouterLink></div>
        </div>
        <label class="span-full">备注<textarea v-model="payload.remarks" maxlength="2000" rows="2" /></label>
      </div>
      <div class="roster-heading"><h2 data-testid="draft-member-count">名单 {{ payload.members.length }} 人</h2><el-button :disabled="payload.members.length >= 500" @click="addMember">添加一位访客</el-button></div>
      <details class="bulk-entry" :open="payload.members.length === 0"><summary>批量粘贴名单</summary><label>批量名单<textarea v-model="bulk" rows="5" @input.stop="editBulk" @change.stop placeholder="姓名、男或女、电话，以制表符分隔，每行一人。最多 500 人。" autocomplete="off" /></label><el-button @click="addBulk">加入名单</el-button></details>
      <div class="roster-editor">
        <article v-for="(member, index) in visibleMembers" :key="member.id" :data-testid="`member-${(page - 1) * 25 + index + 1}`" class="member-editor">
          <div class="roster-heading"><h3>第 {{ (page - 1) * 25 + index + 1 }} 位</h3><el-button @click="payload.members.splice((page - 1) * 25 + index, 1); page = Math.min(page, pageCount); edit()">移出名单</el-button></div>
          <div class="reservation-fields"><label>姓名<input v-model="member.name" :aria-label="`第 ${(page - 1) * 25 + index + 1} 位姓名`" maxlength="100" autocomplete="off" /></label>
            <label>性别<select v-model="member.gender" :aria-label="`第 ${(page - 1) * 25 + index + 1} 位性别`"><option :value="null">待核对</option><option value="MALE">男众</option><option value="FEMALE">女众</option></select></label>
            <label>电话<input v-model="member.phone" :aria-label="`第 ${(page - 1) * 25 + index + 1} 位电话`" maxlength="40" autocomplete="off" /></label>
            <label>证件处理<select :value="member.document.action" :aria-label="`第 ${(page - 1) * 25 + index + 1} 位证件处理`" @change="changeDocument(member, $event)"><option value="KEEP">保留已保存证件</option><option value="SET">填写或替换证件</option><option value="CLEAR">不登记或清除证件</option></select></label>
            <template v-if="member.document.action === 'SET'"><label>证件类型<select v-model="member.document.type" :aria-label="`第 ${(page - 1) * 25 + index + 1} 位证件类型`"><option value="CN_ID">身份证</option><option value="PASSPORT">护照</option><option value="HK_MACAO_PERMIT">港澳证件</option><option value="TAIWAN_PERMIT">台湾证件</option></select></label><label>证件号码<input v-model="member.document.number" :aria-label="`第 ${(page - 1) * 25 + index + 1} 位证件号码`" maxlength="64" autocomplete="off" /></label></template>
            <p v-else-if="member.document.action === 'KEEP' && documentViews[member.id]?.protected" class="muted">{{ documentLabel(documentViews[member.id]?.type ?? '') }}已保护：{{ documentViews[member.id]?.masked }}</p>
          </div>
        </article>
      </div>
      <div v-if="pageCount > 1" class="form-actions"><el-button :disabled="page === 1" @click="page--">上一页名单</el-button><span>第 {{ page }} / {{ pageCount }} 页</span><el-button :disabled="page === pageCount" @click="page++">下一页名单</el-button></div>
      <div class="form-actions"><el-button type="primary" native-type="submit" :loading="operation.busy.value" :disabled="writesBlocked">保存草稿</el-button><span class="muted">{{ saved ? `已保存版本 ${version}` : '尚有内容未保存' }}</span></div>
      </fieldset>
    </form>
    <section v-if="saved && payload.mode === 'PERSON' && payload.source !== 'TEAM' && !reservationId" class="inventory-panel walk-in-panel"><label class="checkbox-label"><input v-model="walkIn" type="checkbox" :disabled="writesBlocked" />散客一步办完：建单、分房与入住一并提交</label><p v-if="walkIn" class="muted">请选择实际房间。名单中的黑名单命中者保留待核对，其他符合条件的同行者可实际入住；房卡、容量等条件不满足时仍不会留下半次办理。</p><AllocationEditor v-if="walkIn" :members="payload.members" :during="payload.during" :disabled="writesBlocked" @change="placements = $event" /></section>
    <div class="form-actions"><el-button type="primary" :disabled="!saved || !payload.members.length || writesBlocked" @click="submit">{{ reservationId ? '保存订单修改' : walkIn ? '确认一步办完' : payload.mode === 'ROOM_BLOCK' ? '建立团队用房订单' : '建立待分房订单' }}</el-button></div>
  </section>
</template>
