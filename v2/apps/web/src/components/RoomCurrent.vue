<script setup lang="ts">
import { ref } from 'vue';
import type { RoomCurrent, RoomSummary } from '@hms/contracts';
import { batchLink, cardBalance, cleaningLabel } from '../inventory/room-detail';
import { displayTime } from '../tasks';

const props = defineProps<{ current: RoomCurrent; room: RoomSummary; initialBatch: string | null }>();
const expanded = ref(props.initialBatch);
</script>
<template>
  <article v-for="stay in current.stays" :key="stay.id" class="current-stay">
    <strong v-if="stay.batch">领卡人 {{ stay.batch.recipientName }}</strong>
    <strong v-else>在住 {{ stay.occupants.join('、') || '住客未登记' }}</strong>
    <p v-if="stay.teamName">团队 / 部门 {{ stay.teamName }}</p>
    <p>预计离店 {{ stay.departureOn ?? '未登记' }}</p>
    <template v-if="stay.batch">
      <p>房卡到期 {{ stay.batch.expiresOn }}</p>
      <a class="text-link" :href="batchLink(room, stay.batch.id)" :aria-expanded="expanded === stay.batch.id"
        :aria-controls="`batch-${stay.batch.id}`" @click.exact.prevent="expanded = expanded === stay.batch.id ? null : stay.batch.id">
        {{ cardBalance(stay.batch) }} · {{ expanded === stay.batch.id ? '收起批次' : '查看批次' }}
      </a>
      <section v-show="expanded === stay.batch.id" :id="`batch-${stay.batch.id}`" aria-label="房卡批次">
        <strong>房卡批次 · {{ displayTime(stay.batch.issuedAt) }} 制卡</strong>
        <p>共 {{ stay.batch.cardCount }} 张 · 已收 {{ stay.batch.returnedCount }} 张</p>
        <p>{{ stay.batch.rooms.join('、') }}</p>
      </section>
    </template>
    <p v-else class="muted">未关联房卡批次</p>
  </article>
  <p v-if="current.cleaning" class="current-cleaning">
    <RouterLink class="text-link" :to="`/tasks/${current.cleaning.id}`">{{ cleaningLabel(current.cleaning) }}</RouterLink>
  </p>
</template>
<style scoped>
.current-stay, .current-cleaning { padding: 12px 16px; margin-bottom: 14px; border-radius: 6px; line-height: 1.8; overflow-wrap: anywhere; }
.current-stay { background: var(--state-in-house-bg); }
.current-cleaning { background: var(--state-cleaning-bg); }
.current-stay > strong { font-size: 17px; }
.current-stay section { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--temple-line); font-size: 13px; }
</style>
