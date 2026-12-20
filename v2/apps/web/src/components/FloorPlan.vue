<script setup lang="ts">
import { computed, ref } from 'vue';
import type { FloorSchema, RoomSummarySchema } from '@hms/contracts';
import RoomState from './RoomState.vue';
type Room = ReturnType<typeof RoomSummarySchema.parse>;
const props = defineProps<{ floor: ReturnType<typeof FloorSchema.parse>; rooms: Room[] }>();
defineEmits<{ select: [room: Room] }>();
const viewMode = ref<'plan' | 'list'>(window.matchMedia('(max-width: 760px)').matches ? 'list' : 'plan');
const positioned = computed(() => props.rooms.filter((room) => room.position !== null));
const unpositioned = computed(() => (props.floor.planAsset && viewMode.value === 'plan' ? props.rooms.filter((room) => room.position === null) : [...props.rooms]).sort((a, b) => Number(a.kind === 'UTILITY') - Number(b.kind === 'UTILITY') || a.number.localeCompare(b.number, 'zh-CN', { numeric: true })));
function position(room: Room) {
  const p = room.position;
  return p ? { left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: `${p.width * 100}%`, height: `${p.height * 100}%` } : {};
}
</script>
<template>
  <div v-if="floor.planAsset" class="floor-view-switch" role="group" aria-label="房态显示方式"><el-button :aria-pressed="viewMode === 'plan'" :type="viewMode === 'plan' ? 'primary' : 'default'" @click="viewMode = 'plan'">平面图</el-button><el-button :aria-pressed="viewMode === 'list'" :type="viewMode === 'list' ? 'primary' : 'default'" @click="viewMode = 'list'">房间列表</el-button></div>
  <div v-if="floor.planAsset && viewMode === 'plan'" class="plan-scroll" aria-label="楼层平面图">
    <div class="floor-plan" :style="{ aspectRatio: `${floor.planAsset.width} / ${floor.planAsset.height}` }">
      <img :key="floor.planAsset.id" :src="`/api/plan-assets/${floor.planAsset.id}`" :alt="`${floor.name}平面图`" />
      <button v-for="room in positioned" :key="room.id" class="plan-room" :style="position(room)" @click="$emit('select', room)"><strong>{{ room.number }}</strong><RoomState :state="room.state" /><small v-if="room.state.baseState === 'IN_HOUSE'" class="room-count">{{ room.state.people === null ? '人数未登记' : `${room.state.people} 人` }} · {{ room.state.occupiedBeds === null ? '床位未登记' : `${room.state.occupiedBeds} 床` }}</small></button>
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
