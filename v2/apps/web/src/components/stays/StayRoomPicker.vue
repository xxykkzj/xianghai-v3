<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { BuildingsResponseSchema, FloorsResponseSchema, FloorRoomsResponseSchema, type RoomSummarySchema, type BuildingSchema } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../../api';
import OutcomeNotice from '../OutcomeNotice.vue';
type Choice = ReturnType<typeof RoomSummarySchema.parse> & { buildingName: string; floorName: string; keyMode: ReturnType<typeof BuildingSchema.parse>['keyMode'] };
const props = defineProps<{ date: string; disabled?: boolean }>();
const emit = defineEmits<{ change: [room: Choice | null] }>();
const value = ref(''); const rooms = shallowRef<Choice[]>([]); const loading = ref(false); const failure = shallowRef<RequestFailure | null>(null);
let sequence = 0; let controller: AbortController | null = null;
async function load() {
  const current = ++sequence; controller?.abort(); controller = new AbortController(); const signal = controller.signal;
  loading.value = true; failure.value = null; value.value = ''; emit('change', null);
  try {
    const buildings = (await request('/api/buildings', BuildingsResponseSchema, { signal })).buildings;
    const choices = await Promise.all(buildings.filter((b) => !b.archived).map(async (building) => {
      const floors = (await request(`/api/buildings/${building.id}/floors`, FloorsResponseSchema, { signal })).floors;
      return (await Promise.all(floors.filter((f) => !f.archived).map(async (floor) => {
        const data = await request(`/api/floors/${floor.id}/rooms?date=${encodeURIComponent(props.date)}`, FloorRoomsResponseSchema, { signal });
        return data.rooms.filter((room) => !room.archived && room.kind === 'GUEST').map((room) => ({ ...room, buildingName: building.name, floorName: floor.name, keyMode: building.keyMode }));
      }))).flat();
    }));
    if (current === sequence) rooms.value = choices.flat();
  } catch (error: unknown) { if (current === sequence) failure.value = toFailure(error); }
  finally { if (current === sequence) loading.value = false; }
}
function selected() { emit('change', rooms.value.find((room) => room.id === value.value) ?? null); }
watch(() => props.date, load); onMounted(load); onBeforeUnmount(() => { ++sequence; controller?.abort(); });
</script>
<template><div><OutcomeNotice v-if="failure" :failure="failure" /><label>目标房间<select v-model="value" aria-label="目标房间" :disabled="disabled || loading" @change="selected"><option value="">{{ loading ? '正在读取房间' : '请选择目标房间' }}</option><option v-for="room in rooms" :key="room.id" :value="room.id">{{ room.buildingName }} · {{ room.floorName }} · {{ room.number }}（{{ room.bedCount }}床，{{ room.keyMode === 'MANUAL' ? '人工房卡' : room.keyMode === 'NONE' ? '无门锁' : '设备模式' }}）</option></select></label><p class="muted">列表供选择；目标日期、性别、容量与清扫状态会由服务器重新核查。</p></div></template>
