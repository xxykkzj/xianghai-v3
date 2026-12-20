<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';
import type { CreateCardBatch } from '@hms/contracts';
import { toFailure, type RequestFailure } from '../../api';
import { loadLedgerRooms } from '../../ledger/api';
import { parseRooms, roomLabel, type LedgerRoom } from '../../ledger/form';
import { beijingToday } from '../../reports/presentation';
import { useSession } from '../../stores/session';
import OutcomeNotice from '../OutcomeNotice.vue';

const props = defineProps<{ disabled: boolean; excluded?: string[]; allowManualFallback?: boolean }>();
const model = defineModel<{ rooms: CreateCardBatch['rooms']; ready: boolean }>({ required: true });
const manualFallback = defineModel<boolean>('manualFallback', { required: true });
const emit = defineEmits<{ edited: [] }>();
const session = useSession();
const catalog = shallowRef<LedgerRoom[] | null>(null);
const available = computed(() => (catalog.value ?? []).filter(room => !props.excluded?.includes(room.roomId)));
const failure = shallowRef<RequestFailure | null>(null);
const loading = ref(false);
const text = ref('');
const selected = ref<string[]>([]);
const genders = ref<Record<string, 'MALE' | 'FEMALE' | undefined>>({});
const parsed = computed(() => parseRooms(text.value, available.value, selected.value));
let controller: AbortController | undefined;

async function load() {
  if (catalog.value || loading.value || !session.has('rooms.summary.read')) return;
  controller = new AbortController();
  const { signal } = controller;
  loading.value = true;
  failure.value = null;
  try {
    const rooms = await loadLedgerRooms(beijingToday(), signal);
    if (!signal.aborted) catalog.value = rooms;
  } catch (error: unknown) {
    if (signal.aborted) return;
    failure.value = toFailure(error);
    if (failure.value.httpStatus === 401 || failure.value.httpStatus === 403) await session.refresh();
  } finally {
    if (!signal.aborted) loading.value = false;
  }
}

function choose(event: Event) {
  const select = event.target as HTMLSelectElement;
  if (select.value && !selected.value.includes(select.value)) selected.value = [...selected.value, select.value];
  select.value = '';
}

watch(text, () => { if (text.value.trim() && !failure.value) void load(); });
watch(() => props.allowManualFallback, allowed => { if (!allowed) manualFallback.value = false; });
watch([text, selected, genders], () => emit('edited'), { deep: true });
watch([parsed, genders], () => {
  model.value = {
    rooms: parsed.value.rooms.map(({ roomId }) => {
      const gender = genders.value[roomId];
      return gender ? { roomId, gender } : { roomId };
    }),
    ready: (!text.value.trim() || catalog.value !== null) && parsed.value.errors.length === 0,
  };
}, { immediate: true, deep: true });
onScopeDispose(() => controller?.abort());
</script>

<template>
  <div v-if="session.has('rooms.summary.read')" class="ledger-fields">
    <label>房号
      <input v-model="text" placeholder="如 东楼/101，西楼/101，可留空" autocomplete="off" :disabled="disabled" @focus="load" />
    </label>
    <OutcomeNotice v-if="failure" :failure="failure" />
    <div v-if="failure"><el-button :disabled="disabled" @click="load">重读房源</el-button></div>
    <p v-if="loading" role="status">正在读取房源…</p>
    <template v-if="allowManualFallback">
      <p class="verification-note">设备模式楼栋请走设备制卡。设备离线且已在必达人工制卡时，可在此补登。</p>
      <label class="checkbox-label">
        <input v-model="manualFallback" type="checkbox" :disabled="disabled" @input.stop />设备离线，人工补登
      </label>
    </template>
    <template v-if="catalog">
      <ul v-if="parsed.errors.length" role="status"><li v-for="error in parsed.errors" :key="error">{{ error }}</li></ul>
      <label>从房源选房
        <select :disabled="disabled" @change="choose">
          <option value="">选择房间</option>
          <option v-for="room in available" :key="room.roomId" :value="room.roomId" :disabled="parsed.rooms.some(choice => choice.roomId === room.roomId)">{{ roomLabel(room) }}</option>
        </select>
      </label>
      <p v-if="parsed.rooms.length" class="muted">不限性别的房间须选入住性别。</p>
      <div v-for="room in parsed.rooms" :key="room.roomId" class="ledger-actions">
        <label>{{ roomLabel(room) }} 入住性别
          <select v-model="genders[room.roomId]" :disabled="disabled">
            <option :value="undefined">按房间规则</option>
            <option value="MALE">男</option>
            <option value="FEMALE">女</option>
          </select>
        </label>
        <el-button v-if="selected.includes(room.roomId)" :disabled="disabled" @click="selected = selected.filter(id => id !== room.roomId)">移出选择</el-button>
      </div>
    </template>
  </div>
</template>
