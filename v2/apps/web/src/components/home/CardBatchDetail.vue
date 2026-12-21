<script setup lang="ts">
import { computed, ref } from 'vue';
import { EditCardBatchRoomsSchema, type CardBatch, type EditCardBatchRooms } from '@hms/contracts';
import { purposeLabels, roomLabel, roomOccupancyLabel, type RoomSelection } from '../../ledger/form';
import LedgerFieldHint from './LedgerFieldHint.vue';
import { batchBadges, headcountLabel, remainingCards } from '../../ledger/status';
import { displayInstant } from '../../stays/time';
import { useSession } from '../../stores/session';
import CardBatchRooms from './CardBatchRooms.vue';
import StatusBadge from '../ui/StatusBadge.vue';

const props = defineProps<{
  batch: CardBatch; disabled: boolean; canManage: boolean; canRegisterOnly: boolean;
  allowManualFallback: boolean; roomClearanceRequired: boolean; canSearchHistory?: boolean;
}>();
const emit = defineEmits<{ save: [input: EditCardBatchRooms]; edited: []; 'search-history': [room: { roomId: string; label: string }] }>();
const session = useSession();
const edit = ref<'add' | 'remove' | null>(null);
const removal = ref<CardBatch['rooms'][number] | null>(null);
const reason = ref('');
const manualFallback = ref(false);
const roomCardsCleared = ref(false);
const requireClearance = computed(() => remainingCards(props.batch) > 0 || props.roomClearanceRequired);
const canEditRooms = computed(() => props.canManage && props.batch.source !== 'IMPORT');
const selection = ref<RoomSelection>({ rooms: [] });
const revealRoomIssue = ref(false);
const excluded = computed(() => props.batch.rooms.map(room => room.roomId));
const roomIssue = computed(() => {
  if (selection.value.deferIssue && !revealRoomIssue.value) return undefined;
  return selection.value.issue ?? (!selection.value.rooms.length ? { field: 'rooms', error: '请填写要添加的房号。' } : undefined);
});
const error = ref('');

function start(mode: 'add' | 'remove' | null, room: CardBatch['rooms'][number] | null = null) {
  error.value = '';
  reason.value = '';
  manualFallback.value = false;
  roomCardsCleared.value = false;
  revealRoomIssue.value = false;
  edit.value = mode;
  removal.value = room;
  emit('edited');
}

function save(registerOnly = false) {
  if (props.disabled || !canEditRooms.value) return;
  revealRoomIssue.value = true;
  if (edit.value === 'add' && (roomIssue.value || (!registerOnly && props.allowManualFallback && !manualFallback.value))) return;
  if (edit.value === 'remove' && requireClearance.value && !roomCardsCleared.value) return;
  const result = EditCardBatchRoomsSchema.safeParse(edit.value === 'add'
    ? { action: 'add', rooms: selection.value.rooms, registerOnly,
        ...(!registerOnly && props.allowManualFallback && manualFallback.value ? { manualFallback: true } : {}) }
    : { action: 'remove', linkId: removal.value?.linkId, reason: reason.value,
        ...(roomCardsCleared.value ? { confirmRoomCardsCleared: true } : {}) });
  error.value = result.success ? '' : (result.error.issues[0]?.message ?? '请核对房间和原因。');
  if (result.success) emit('save', result.data);
}
</script>

<template>
  <div class="ledger-fields">
    <div class="ledger-actions">
      <StatusBadge v-for="badge in batchBadges(batch)" :key="badge.label" :state="badge.state" :label="badge.label" />
    </div>
    <dl class="ledger-details">
      <template v-if="batch.approvalInboxId">
        <template v-if="session.has('approvals.read')">
          <dt>来源审批</dt><dd><RouterLink :to="'/approvals/' + batch.approvalInboxId">查看审批和登记进度</RouterLink></dd>
        </template>
        <dt>计划到离</dt><dd>{{ batch.arrivalOn || '未登记' }} 至 {{ batch.departureOn || '未登记' }}</dd>
      </template>
      <dt>领卡人</dt><dd>{{ batch.recipientName }}</dd>
      <dt>团队或部门</dt><dd>{{ batch.teamName || '—' }}</dd>
      <dt>人数</dt><dd>{{ headcountLabel(batch.headcount) }}</dd>
      <dt>用途</dt><dd>{{ purposeLabels[batch.purpose] }}</dd>
      <dt>卡数</dt><dd>共 {{ batch.cardCount }} 张，已收 {{ batch.returnedCount }} 张，未收 {{ remainingCards(batch) }} 张</dd>
      <dt>到期日</dt><dd>{{ batch.expiresOn }}（北京时间）</dd>
      <dt>做卡登记</dt><dd>{{ batch.issuedByName }} · {{ displayInstant(batch.issuedAt) }}</dd>
      <dt>卡面号</dt><dd>{{ batch.cardNumbers.filter(Boolean).join('、') || '未登记' }}</dd>
      <dt>必达注销</dt><dd>{{ batch.markedDisabledInLock ? '已确认' : '未确认' }}</dd>
      <template v-if="batch.manualFallback"><dt>补登方式</dt><dd>设备离线，人工补登</dd></template>
      <dt>备注</dt><dd>{{ batch.remarks || '—' }}</dd>
    </dl>
    <h3>已登记房间</h3>
    <p v-if="batch.source === 'IMPORT'" class="muted">历史记录，房间关联在导入时确定</p>
    <p v-if="!batch.rooms.length" class="muted">暂无房间。</p>
    <p v-if="batch.needsReview" class="verification-note">请核对批次登记与实际住宿安排。</p>
    <ul v-if="batch.rooms.length" class="ledger-fields ledger-room-links">
      <li v-for="room in batch.rooms" :key="room.linkId" :class="{ muted: room.departed }">
        <strong>{{ roomLabel(room) }}</strong>
        <span v-if="roomOccupancyLabel(room)">{{ roomOccupancyLabel(room) }}</span>
        <template v-if="room.stayId && room.reservationId">
          <RouterLink :to="`/reservations/${room.reservationId}#stay-${room.stayId}`">住宿段</RouterLink>
          <RouterLink :to="{ path: '/key-cards', query: { stay: room.stayId, ledger: '1' } }">查已有单卡</RouterLink>
        </template>
        <span v-else class="muted">只登记</span>
        <el-button v-if="canSearchHistory" link type="primary" :aria-label="'查本房历史 ' + roomLabel(room)"
          @click="emit('search-history', { roomId: room.roomId, label: roomLabel(room) })">查本房历史</el-button>
        <el-button v-if="canEditRooms" size="small" :disabled="disabled" @click="start('remove', room)">移除</el-button>
      </li>
    </ul>
    <div v-if="canEditRooms && remainingCards(batch) > 0 && edit !== 'add'">
      <el-button :disabled="disabled" @click="start('add')">添加房间</el-button>
    </div>
    <form v-if="canEditRooms && edit === 'add'" class="ledger-fields" @submit.prevent="save()">
      <CardBatchRooms v-model="selection" v-model:manual-fallback="manualFallback" :allow-manual-fallback="allowManualFallback"
        :disabled="disabled" :excluded="excluded" @edited="revealRoomIssue = false; emit('edited')" />
      <LedgerFieldHint v-if="roomIssue" :issue="roomIssue" />
      <LedgerFieldHint v-else-if="allowManualFallback && !manualFallback"
        :issue="{ field: 'manualFallback', error: '设备离线且已人工制卡时，请勾选人工补登。' }" />
      <div class="ledger-actions">
        <el-button native-type="submit" type="primary"
          :disabled="disabled || !!roomIssue || (allowManualFallback && !manualFallback)">保存房间</el-button>
        <el-button v-if="canRegisterOnly" :disabled="disabled || !!roomIssue" @click="save(true)">只登记不占房</el-button>
        <el-button :disabled="disabled" @click="start(null)">取消</el-button>
      </div>
    </form>
    <form v-if="canEditRooms && edit === 'remove' && removal" class="ledger-fields" @submit.prevent="save()">
      <p>移除 {{ roomLabel(removal) }}。有住宿段时，仅适用于误录且房间未实际使用的情况。</p>
      <label>移除原因<textarea v-model="reason" rows="2" maxlength="500" :disabled="disabled" required /></label>
      <label v-if="requireClearance" class="checkbox-label">
        <input v-model="roomCardsCleared" type="checkbox" :disabled="disabled" />这间房的卡已收回或已在必达按房退房
      </label>
      <div class="ledger-actions">
        <el-button native-type="submit" type="primary" :disabled="disabled || !reason.trim() || (requireClearance && !roomCardsCleared)">确认移除</el-button>
        <el-button :disabled="disabled" @click="start(null)">取消</el-button>
      </div>
    </form>
    <p v-if="error" class="verification-note" role="alert">{{ error }}</p>
  </div>
</template>
