<script setup lang="ts">
import { computed, ref } from 'vue';
import type { FloorSchema, RoomSummarySchema } from '@hms/contracts';
import RoomState from './RoomState.vue';
import { roomStatusTokens, statusTokens } from '../status/tokens';
import { stateLabels } from '../inventory/presentation';

const legend = ['AVAILABLE', 'HELD', 'IN_HOUSE', 'NEEDS_CLEANING', 'CLOSED'] as const;
type Room = ReturnType<typeof RoomSummarySchema.parse>;
const props = defineProps<{ floor: ReturnType<typeof FloorSchema.parse>; rooms: Room[] }>();
defineEmits<{ select: [room: Room] }>();
const viewMode = ref<'plan' | 'list'>(window.matchMedia('(max-width: 760px)').matches ? 'list' : 'plan');
const positioned = computed(() => props.rooms.filter((room) => room.position !== null));
const unpositioned = computed(() => (props.floor.planAsset && viewMode.value === 'plan' ? props.rooms.filter((room) => room.position === null) : [...props.rooms]).sort((a, b) => Number(a.kind === 'UTILITY') - Number(b.kind === 'UTILITY') || a.number.localeCompare(b.number, 'zh-CN', { numeric: true })));
function position(room: Room) {
  const p = room.position;
  if (!p) return {};
  const token = room.state.needsVerification ? 'verify' : roomStatusTokens[room.state.baseState];
  // 数字房号和中文房名占用的字宽不同，窄房间也要留出完整房号。
  const em = Array.from(room.number).reduce((width, char) => width + (/\d/.test(char) ? 0.65 : 1), 0);
  return {
    '--number-width': em,
    left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: `${p.width * 100}%`,
    height: `${p.height * 100}%`, ...statusTokens[token],
  };
}
function occupancy(room: Room) {
  return `${room.state.people === null ? '人数未登记' : `${room.state.people} 人`} · ${room.state.occupiedBeds === null ? '床位未登记' : `${room.state.occupiedBeds} 床`}`;
}
function roomLabel(room: Room) {
  return [room.number, stateLabels[room.state.baseState], room.state.needsVerification && '待核对',
    room.state.baseState === 'IN_HOUSE' && occupancy(room)].filter(Boolean).join(' ');
}
</script>
<template>
  <div class="plan-tools">
    <div class="plan-legend" aria-label="房态图例">
      <span v-for="key in legend" :key="key" :style="statusTokens[roomStatusTokens[key]]">{{ stateLabels[key] }}</span>
      <span :style="statusTokens.verify">待核对</span>
    </div>
    <div v-if="floor.planAsset" class="floor-view-switch" role="group" aria-label="房态显示方式"><el-button :aria-pressed="viewMode === 'plan'" :type="viewMode === 'plan' ? 'primary' : 'default'" @click="viewMode = 'plan'">平面图</el-button><el-button :aria-pressed="viewMode === 'list'" :type="viewMode === 'list' ? 'primary' : 'default'" @click="viewMode = 'list'">房间列表</el-button></div>
  </div>
  <div v-if="floor.planAsset && viewMode === 'plan'" class="plan-scroll" aria-label="楼层平面图">
    <div class="floor-plan" :style="{ '--ratio': floor.planAsset.width / floor.planAsset.height, aspectRatio: `${floor.planAsset.width} / ${floor.planAsset.height}` }">
      <img :key="floor.planAsset.id" :src="`/api/plan-assets/${floor.planAsset.id}`" :alt="`${floor.name}平面图`" />
      <button v-for="room in positioned" :key="room.id" class="plan-room" :style="position(room)"
        :aria-label="roomLabel(room)" :title="roomLabel(room)" @click="$emit('select', room)">
        <strong>{{ room.number }}</strong>
        <RoomState class="plan-status" :state="room.state" />
        <small v-if="room.state.baseState === 'IN_HOUSE'" class="room-count">{{ occupancy(room) }}</small>
      </button>
    </div>
  </div>
  <p v-else-if="!floor.planAsset" class="muted plan-hint">此楼层尚未上传平面图，以下按房号查看。</p>
  <h2 v-if="floor.planAsset && viewMode === 'plan' && unpositioned.length" class="unpositioned-heading">未标注位置的房间</h2>
  <div class="room-grid" aria-label="房间列表">
    <button v-for="room in unpositioned" :key="room.id" class="room-tile" :class="`tile-${room.state.baseState.toLowerCase()}`" @click="$emit('select', room)">
      <span class="room-tile-heading"><strong>{{ room.number }}</strong><small>{{ room.kind === 'UTILITY' ? '非客房' : `${room.bedCount} 张床` }}</small></span>
      <span class="room-tile-status"><RoomState :state="room.state" /></span>
      <span v-if="room.state.baseState === 'IN_HOUSE'" class="room-count">{{ room.state.people === null ? '人数未登记' : `在住 ${room.state.people} 人` }} · {{ room.state.occupiedBeds === null ? '床位未登记' : `占 ${room.state.occupiedBeds} 床` }}</span>
      <span v-else-if="room.tags.length" class="room-count">{{ room.tags.join(' · ') }}</span>
    </button>
  </div>
</template>
<style scoped>
.plan-tools, .plan-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.plan-tools { justify-content: space-between; margin-bottom: 10px; }
.floor-view-switch { margin-bottom: 0; }
.plan-legend span { font-size: 13px; padding: 3px 9px; border-radius: 4px; border: 1px solid currentColor; }
.floor-plan { margin-inline: auto; }
.plan-room { container-type: size; border-color: currentColor; border-radius: 6px; gap: 3px; padding: 0; }
.plan-room:hover, .plan-room:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
.plan-room strong {
  font: 600 20px/1.2 var(--font-num);
  font-size: min(20px, 75cqh, calc(96cqw / var(--number-width)));
  white-space: nowrap;
}
.plan-room .room-count { color: inherit; }
@container (width < 170px) or (height < 86px) {
  .plan-room .room-count { display: none; }
}
@container (width < 136px) {
  .plan-room .room-state-needs-verification { display: none; }
}
@container (width < 80px) or (height < 60px) {
  .plan-room .plan-status { display: none; }
  .plan-room strong { font-size: min(16px, 75cqh, calc(96cqw / var(--number-width))); }
}
@media (min-width: 768px) {
  .floor-plan {
    width: min(100%, calc(max(340px, 100dvh - 384px) * var(--ratio)));
  }
}
</style>
