<script setup lang="ts">
import { RoomResponseSchema, type CardBatchResponseSchema } from '@hms/contracts';
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { useLatestRead } from '../../integrations/read';
import { roomLabel } from '../../ledger/form';
import { useSession } from '../../stores/session';
import OutcomeNotice from '../OutcomeNotice.vue';

const props = defineProps<{ receipt: ReturnType<typeof CardBatchResponseSchema.parse> }>();
const session = useSession();
const router = useRouter();
const location = useLatestRead(RoomResponseSchema);
const canViewCleaning = computed(() => session.has('rooms.summary.read') && session.has('rooms.detail.read') && session.has('tasks.read'));
const departed = computed(() => {
  const { batch, departedRooms } = props.receipt;
  const ids = new Set(departedRooms?.map(room => room.linkId));
  return batch.rooms.filter(room => ids.has(room.linkId));
});
const unoccupied = computed(() => props.receipt.batch.rooms.filter(room => room.stayId === null));
const approvalId = computed(() => session.has('approvals.read') ? props.receipt.batch.approvalInboxId : null);

async function viewCleaning(roomId: string) {
  if (!canViewCleaning.value || location.loading.value) return;
  const current = props.receipt;
  const result = await location.load('/api/rooms/' + roomId);
  if (!result || props.receipt !== current || !canViewCleaning.value) return;
  const { buildingId, floorId, id } = result.room;
  await router.push({ path: '/rooms', query: { building: buildingId, floor: floorId, room: id } });
}
</script>

<template>
  <div v-if="departed.length || unoccupied.length || approvalId" data-testid="card-ledger-receipt">
    <template v-if="departed.length">
      <ul aria-label="本次离店房间">
        <li v-for="room in departed" :key="room.linkId">
          {{ roomLabel(room) }}
          <el-button v-if="canViewCleaning" link type="primary" :aria-label="'查看清扫 ' + roomLabel(room)"
            :disabled="location.loading.value" @click="viewCleaning(room.roomId)">查看清扫</el-button>
        </li>
      </ul>
      <p>本批已收 {{ receipt.batch.returnedCount }} / {{ receipt.batch.cardCount }} 张 · {{ receipt.batch.markedDisabledInLock ? '已登记必达注销' : '未登记必达注销' }}</p>
      <OutcomeNotice v-if="canViewCleaning && location.failure.value" :failure="location.failure.value" />
    </template>
    <template v-else-if="unoccupied.length">
      <p>以下房间只登记领卡，未占房。</p>
      <ul aria-label="仅登记未占房的房间">
        <li v-for="room in unoccupied" :key="room.linkId">{{ roomLabel(room) }}</li>
      </ul>
    </template>
    <RouterLink v-if="approvalId" :to="'/approvals/' + approvalId">返回原审批</RouterLink>
  </div>
</template>
