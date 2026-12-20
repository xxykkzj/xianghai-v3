<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import StatusBadge from '../components/ui/StatusBadge.vue';
import CopyReference from '../components/ui/CopyReference.vue';
import { reservationStatusTokens } from '../status/tokens';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { AllocationPlanSchema, TeamRoomAddResponseSchema, type TeamRoomAdd, DraftResponseSchema, ReservationResponseSchema, StayOperationResponseSchema, roomCardClearanceIntent, type StayOperationResponse, type Reservation } from '@hms/contracts';
import { takeWalkIn } from '../reservations/walk-in-notice';
import { canClearMember, clearanceBody } from '../blacklists/clearance';
import { request, RequestFailure, toFailure } from '../api';
import { useSession } from '../stores/session';
import { useProtectedOperation } from '../reservations/operation';
import { useCardRiskConfirmation } from '../stays/card-risk';
import { roomCardsToClear } from '../stays/room-card-clearance';
import CardRiskConfirmationPanel from '../components/stays/CardRiskConfirmationPanel.vue';
import { documentLabel, reservationStatus, sourceLabels, stayLabels } from '../reservations/presentation';
import OutcomeNotice from '../components/OutcomeNotice.vue';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
import AllocationEditor from '../components/AllocationEditor.vue';
import StayWorkspace from '../components/stays/StayWorkspace.vue';
import RoomBlockAllocationEditor from '../components/RoomBlockAllocationEditor.vue';
import RoomBlockEditor from '../components/teams/RoomBlockEditor.vue';
const id = String(useRoute().params['id']); const router = useRouter(); const session = useSession();
const reservation = shallowRef<Reservation | null>(null); const failure = shallowRef<RequestFailure | null>(null); const loading = ref(false); const allocationOpen = ref(false);
const stayResult = shallowRef<StayOperationResponse | null>(null);
const walkInNotice = takeWalkIn(id,session.epoch);
const reason = ref(''); const clearanceReasons = ref<Record<string, string>>({}); const memberPage = ref(1);
const currentMembers = computed(() => reservation.value?.members.filter((member) => member.status === 'ACTIVE') ?? []);
const visibleMembers = computed(() => reservation.value?.members.slice((memberPage.value - 1) * 25, memberPage.value * 25) ?? []);
const pageCount = computed(() => Math.max(1, Math.ceil((reservation.value?.members.length ?? 0) / 25)));
const outstandingWarnings = computed(() => reservation.value?.warnings.filter((warning) => !warning.acknowledged) ?? []);
let sequence = 0; let controller: AbortController | null = null;
const operation = useProtectedOperation(`reservation:${id}`, async (body) => {
  ++sequence; controller?.abort(); loading.value = false;
  const draft = DraftResponseSchema.safeParse(body);
  if (draft.success) { const unregistered=draft.data.draft.payload.source==='FRONT_DESK'&&draft.data.draft.payload.mode==='ROOM_BLOCK'&&draft.data.draft.payload.members.length===0; await router.push(`/reservations/${unregistered?'unregistered/':''}drafts/${draft.data.draft.id}`); return; }
  const added = TeamRoomAddResponseSchema.safeParse(body);
  if (added.success) { reservation.value = added.data.reservation; allocationOpen.value = false; operation.success.value = `已增加 ${added.data.addedStayIds.length} 间房，原房间保持不变。`; return; }
  const stay = StayOperationResponseSchema.safeParse(body);
  if (stay.success) { stayResult.value = stay.data; reservation.value = stay.data.reservation; allocationOpen.value = false; operation.success.value = '住宿操作已确认。'; return; }
  reservation.value = ReservationResponseSchema.parse(body).reservation; allocationOpen.value = false; reason.value = ''; operation.success.value = '操作已确认，订单已更新。';
});
const cardRisk = useCardRiskConfirmation(operation);
const writesBlocked = computed(() => operation.blocked.value || cardRisk.pending.value !== null);
async function load() {
  const current = ++sequence; controller?.abort(); controller = new AbortController(); loading.value = true; failure.value = null; allocationOpen.value = false;
  try { const response = await request(`/api/reservations/${id}`, ReservationResponseSchema, { signal: controller.signal }); if (current === sequence) reservation.value = response.reservation; }
  catch (error: unknown) { if (current === sequence) failure.value = toFailure(error); }
  finally { if (current === sequence) loading.value = false; }
}
function arrangement(memberId: string) {
  if (!reservation.value) return '';
  if (reservation.value.mode === 'ROOM_BLOCK') return '完整名单，不记录个人房间';
  if (reservation.value.unassignedMemberIds.includes(memberId)) return '待分房';
  return reservation.value.stays.flatMap((stay) => {
    if (stay.occupants) return stay.occupants.filter(person=>person.memberId===memberId&&person.active).map(person=>`${stay.roomNumber} · ${stayLabels[person.status]}`);
    return ['RESERVED','IN_HOUSE'].includes(stay.status)&&stay.memberIds.includes(memberId)?[`${stay.roomNumber} · ${stayLabels[stay.status]}`]:[];
  }).join('、') || '无有效安排';
}
async function edit() { if (reservation.value) await operation.run(`/api/reservations/${id}/draft`, { draftId: crypto.randomUUID(), expectedVersion: reservation.value.version }, DraftResponseSchema); }
async function allocation(plan: ReturnType<typeof AllocationPlanSchema.parse>) { await cardRisk.run('ALLOCATE', `/api/reservations/${id}/allocation/commit`, plan, ReservationResponseSchema); }
async function addTeamRooms(body:TeamRoomAdd) { await cardRisk.run('TEAM_ADD', `/api/reservations/${id}/team-rooms/add`, body, TeamRoomAddResponseSchema); }
async function cancel() { if (reservation.value && reason.value.trim()) await operation.run(`/api/reservations/${id}/cancel`, { expectedVersion: reservation.value.version, reason: reason.value }, ReservationResponseSchema); }
async function restore() { if (reservation.value?.lastCancellationEventId) await operation.run(`/api/reservations/${id}/restore`, { expectedVersion: reservation.value.version, cancellationEventId: reservation.value.lastCancellationEventId }, ReservationResponseSchema); }
let lastStayWrite: { url: string; intent: string; key: string } | undefined;
async function stayOperation(command: { url: string; body: unknown }) {
  if (writesBlocked.value) return;
  const { intent, confirmed } = roomCardClearanceIntent(command.body);
  const serialized = JSON.stringify(intent);
  const resumeKey = confirmed && lastStayWrite?.url === command.url && lastStayWrite.intent === serialized
    && roomCardsToClear(operation.failure.value).length ? lastStayWrite.key : undefined;
  if (command.url.endsWith('/check-in')) await cardRisk.run('CHECK_IN', command.url, command.body, StayOperationResponseSchema);
  else {
    const key = command.url.endsWith('/move')
      ? await cardRisk.run('MOVE', command.url, command.body, StayOperationResponseSchema, 'POST', resumeKey)
      : await operation.run(command.url, command.body, StayOperationResponseSchema, 'POST', undefined, resumeKey);
    lastStayWrite = key ? { url: command.url, intent: serialized, key } : undefined;
  }
}
async function acknowledge() { if (reservation.value) await operation.run(`/api/reservations/${id}/acknowledge-warnings`, { expectedVersion: reservation.value.version, warningIds: outstandingWarnings.value.map((warning) => warning.id) }, ReservationResponseSchema); }
async function clearance(memberId: string) { const member=reservation.value?.members.find(value=>value.id===memberId);if (!reservation.value||!member||member.status!=='ACTIVE'||!canClearMember(member,session.has)||!clearanceReasons.value[memberId]?.trim())return;try{await operation.run(`/api/reservations/${id}/members/${memberId}/blacklist-clearance`,clearanceBody(member,reservation.value.version,clearanceReasons.value[memberId]!),ReservationResponseSchema);}catch(error:unknown){failure.value=toFailure(error);} }
onMounted(load); onBeforeUnmount(() => { ++sequence; controller?.abort(); });
</script>
<template>
  <section>
    <PageHeader title="预订详情" description="名单与住宿安排分别保留，取消只释放本次待入住占用。"><template #actions><div class="form-actions"><RouterLink to="/reservations" class="text-link">预订列表</RouterLink><RouterLink v-if="reservation && session.has('audit.read')" class="text-link" :to="`/audit/reservation/${reservation.id}`">查看订单操作记录</RouterLink><el-button :loading="loading" :disabled="writesBlocked" @click="load">刷新订单</el-button></div></template></PageHeader>

    <p v-if="walkInNotice" class="verification-note" role="status">本次快速办理：已实际入住 {{ walkInNotice.checkedInCount }} 人；黑名单待核对 {{ walkInNotice.pendingBlacklistCount }} 人。<span v-if="walkInNotice.pendingBlacklistCount">待核对者仍在原订单名单与房间安排中，请在下方逐人核对、附理由放行或移出，不代表全员已经入住。</span></p>
    <ProtectedOperationNotice :operation="cardRisk.noticeOperation" />
    <CardRiskConfirmationPanel v-if="cardRisk.pending.value" :key="cardRisk.pending.value.snapshot" :risk="cardRisk.pending.value" :confirmed="cardRisk.confirmed.value" :stale="cardRisk.stale.value" :request-id="cardRisk.requestId.value" :disabled="operation.blocked.value" @update:confirmed="cardRisk.confirmed.value = $event" @confirm="cardRisk.confirm" @cancel="cardRisk.cancel" />
    <OutcomeNotice v-if="failure" :failure="failure" />
    <template v-if="reservation">
      <section class="reservation-summary inventory-panel" data-testid="reservation-summary"><div class="roster-heading"><h2>{{ reservation.reference }}</h2><CopyReference :reference="reservation.reference" /><StatusBadge :state="reservationStatusTokens[reservation.status]" :label="reservationStatus(reservation)" /></div><p>{{ reservation.during.from }} 至 {{ reservation.during.to }} · {{ sourceLabels[reservation.source] }} · {{ reservation.mode === 'PERSON' ? '按人安排' : reservation.source === 'TEAM' ? '团队按房' : '按房预约' }}</p><p v-if="reservation.source === 'TEAM'">{{reservation.team?.name || '团队名称未登记'}} · {{reservation.team?.categoryNameSnapshot || '类别未登记'}}</p><p>名单 {{ currentMembers.length }} 人<span v-if="reservation.mode === 'PERSON'"> · 待分房 {{ reservation.unassignedMemberIds.length }} 人</span><span v-else> · 有效用房 {{reservation.stays.filter(stay=>['RESERVED','IN_HOUSE'].includes(stay.status)).length}} 间 · 实际在住人数未登记</span></p><p v-if="reservation.contact">联系人 {{ reservation.contact.name }}<span v-if="reservation.contact.phone"> · {{ reservation.contact.phone }}</span></p><p v-if="reservation.referrer">推荐人 {{ reservation.referrer }}</p><p v-if="reservation.remarks">{{ reservation.remarks }}</p><div class="form-actions"><el-button :disabled="writesBlocked || reservation.status === 'CANCELLED'" @click="edit">{{reservation.source === 'TEAM' ? '修改团队名单' : reservation.mode === 'ROOM_BLOCK' ? '修改预约日期' : '修改日期与名单'}}</el-button><el-button v-if="reservation.mode === 'PERSON'" type="primary" :disabled="writesBlocked || reservation.status === 'CANCELLED'" @click="allocationOpen = !allocationOpen">{{ allocationOpen ? '收起分房' : '安排房间' }}</el-button><el-button v-if="reservation.mode === 'ROOM_BLOCK' && reservation.source !== 'TEAM'" type="primary" :disabled="writesBlocked || reservation.status === 'CANCELLED'" @click="allocationOpen = !allocationOpen">{{allocationOpen ? '收起按房安排' : '安排预约房间'}}</el-button><el-button v-if="reservation.mode === 'ROOM_BLOCK' && reservation.source === 'TEAM'" type="primary" :disabled="writesBlocked || reservation.status === 'CANCELLED'" @click="allocationOpen = !allocationOpen">{{allocationOpen ? '收起团队加房' : '给本团加房'}}</el-button></div></section>
      <section v-if="reservation.migrationRoomDemands?.length" class="inventory-panel" data-testid="migration-room-demands"><h2>原预订的房间需求</h2><p>以下为迁移时核对的原始需求。当前安排请查看下方住宿记录；房型与间数不会自动占用房间。</p><ul><li v-for="demand in reservation.migrationRoomDemands" :key="demand.id">{{demand.roomTypeName}} · {{demand.roomCount}} 间 · {{demand.during.from}} 至 {{demand.during.to}} · {{demand.gender === 'MALE' ? '男众' : demand.gender === 'FEMALE' ? '女众' : '性别待核对'}}</li></ul></section>
      <section v-if="reservation.approval" class="inventory-panel" data-testid="reservation-approval"><h2>来源审批</h2><RouterLink :to="`/approvals/${reservation.approval.inboxId}`">核对审批 {{reservation.approval.instanceReference}}</RouterLink><p v-if="reservation.approval.sourceState === 'REVOKED' || reservation.approval.sourceState === 'REFUSED' || reservation.approval.revokedAt" class="verification-note">来源审批已撤销或终止；订单与已有住宿仍保留，请前台核对，不会自动释放房间。</p><p v-if="reservation.approval.approvalLink"><a :href="reservation.approval.approvalLink" target="_blank" rel="noreferrer noopener">在钉钉查看来源审批</a></p></section>
      <section v-if="outstandingWarnings.length" class="verification-note"><h2>名单提醒 · {{outstandingWarnings.length}} 项</h2><ul class="roster-warning-list"><li v-for="warning in outstandingWarnings" :key="warning.id">{{reservation.members.find(member=>member.id===warning.memberId)?.name || '名单成员'}}：{{ warning.message }}<span v-if="warning.reservationReference"> · 订单 {{ warning.reservationReference }}</span><span v-if="warning.during"> · {{ warning.during.from }} 至 {{ warning.during.to }}</span></li></ul><p>名单重叠可以保留。实际按人分房仍会核对是否已有同日期住宿。</p><el-button :disabled="writesBlocked" @click="acknowledge">已核对这些提醒，保留名单</el-button></section>
      <RoomBlockAllocationEditor v-if="allocationOpen && reservation.mode === 'ROOM_BLOCK' && reservation.source !== 'TEAM'" :key="reservation.version" :reservation="reservation" :disabled="writesBlocked" @confirm="allocation" />
      <RoomBlockEditor v-if="allocationOpen && reservation.mode === 'ROOM_BLOCK' && reservation.source === 'TEAM'" :key="reservation.version" :reservation="reservation" :disabled="writesBlocked" @confirm="addTeamRooms"/>
      <AllocationEditor v-if="allocationOpen && reservation.mode === 'PERSON'" :key="reservation.version" :reservation="reservation" :members="currentMembers" :during="reservation.during" :disabled="writesBlocked" @confirm="allocation" />
      <StayWorkspace v-if="reservation.mode === 'ROOM_BLOCK'" :reservation="reservation" :disabled="writesBlocked" :result="stayResult" :write-failure="operation.failure.value" @submit="stayOperation" />
      <section v-if="reservation.members.length || reservation.mode === 'PERSON' || reservation.source === 'TEAM'" class="reservation-section" data-testid="reservation-members"><h2>访客名单</h2><div class="table-scroll"><table><thead><tr><th>姓名</th><th>性别</th><th>电话</th><th>证件</th><th>安排</th></tr></thead><tbody><tr v-for="member in visibleMembers" :key="member.id" :class="{ 'member-flagged': member.blacklistMatches.length && !member.blacklistCleared }"><td><RouterLink v-if="session.has('people.read')" :to="`/people/${member.personId}`">{{ member.name }}</RouterLink><span v-else>{{ member.name }}</span><span v-if="member.status !== 'ACTIVE'">（{{ member.status === 'CANCELLED' ? '已取消' : '已移出' }}）</span><div v-for="match in member.blacklistMatches" :key="match.id" class="danger-text">{{ match.kind === 'EXACT' ? '黑名单命中' : '黑名单疑似' }}：{{ match.reason }}</div><p v-if="member.blacklistCleared">已按当前匹配记录附理由放行</p></td><td>{{ member.gender === 'MALE' ? '男众' : member.gender === 'FEMALE' ? '女众' : '待核对' }}</td><td>{{ member.phone || '未登记' }}</td><td>{{ member.document.protected ? `${documentLabel(member.document.type)} ${member.document.masked}` : '未登记' }}</td><td>{{ arrangement(member.id) }}</td></tr></tbody></table></div>
      <div v-for="member in visibleMembers.filter((item) => item.status==='ACTIVE' && item.blacklistMatches.length && !item.blacklistCleared)" :key="member.id" class="verification-note"><p>{{ member.name }}的入住需处理黑名单提示，其余访客名单保持不变。</p><div v-if="canClearMember(member,session.has)" class="inventory-form"><label>{{ member.blacklistClearanceRequirement==='ADMIN' ? '管理员放行理由' : '疑似命中核对理由' }}<input v-model="clearanceReasons[member.id]" :aria-label="`${member.name}放行理由`" maxlength="500" /></label><el-button :disabled="writesBlocked || !clearanceReasons[member.id]?.trim()" @click="clearance(member.id)">为{{ member.name }}附理由放行</el-button></div><p v-else-if="!member.blacklistMatchesComplete">匹配记录共 {{ member.blacklistMatchCount }} 条，超过展示上限，请管理员维护名单后重新核对。</p><p v-else-if="member.blacklistClearanceRequirement==='ADMIN'">此人有确认命中，需管理员核对并附理由放行。</p><el-button :disabled="writesBlocked" @click="edit">修改名单，逐人移出</el-button></div>
      <div v-if="pageCount > 1" class="form-actions"><el-button :disabled="memberPage === 1" @click="memberPage--">上一页名单</el-button><span>第 {{ memberPage }} / {{ pageCount }} 页</span><el-button :disabled="memberPage === pageCount" @click="memberPage++">下一页名单</el-button></div></section>
      <StayWorkspace v-if="reservation.mode === 'PERSON'" :reservation="reservation" :disabled="writesBlocked" :result="stayResult" :write-failure="operation.failure.value" @submit="stayOperation" />
      <section class="inventory-panel reservation-actions"><h2>取消与恢复</h2><p>取消仅释放待入住的未来占用，已经入住的记录保持不变。恢复仅针对本次取消，单独标记未使用或调整过的旧记录不会复活。</p><label>订单操作原因<input v-model="reason" maxlength="500" :disabled="writesBlocked" /></label><div class="form-actions"><el-button v-if="reservation.status !== 'CANCELLED'" :disabled="writesBlocked || !reason.trim()" @click="cancel">取消待入住预订</el-button><el-button v-if="reservation.lastCancellationEventId && reservation.status !== 'ACTIVE'" :disabled="writesBlocked" @click="restore">恢复此次取消</el-button></div></section>
    </template>
  </section>
</template>
