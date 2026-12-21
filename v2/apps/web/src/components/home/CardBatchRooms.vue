<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, shallowRef, useId, watch } from 'vue';
import { toFailure, type RequestFailure } from '../../api';
import { loadLedgerRooms } from '../../ledger/api';
import { parseRooms, replaceRoom, roomLabel, roomSelection, roomToken, suggestRooms, type LedgerRoom, type RoomSelection } from '../../ledger/form';
import { genderLabels, stateLabels } from '../../inventory/presentation';
import { beijingToday } from '../../reports/presentation';
import { useSession } from '../../stores/session';
import OutcomeNotice from '../OutcomeNotice.vue';

const props = defineProps<{ disabled: boolean; excluded?: string[]; allowManualFallback?: boolean }>();
const model = defineModel<RoomSelection>({ required: true });
const manualFallback = defineModel<boolean>('manualFallback', { required: true });
const emit = defineEmits<{ edited: [] }>();
const session = useSession();
const catalog = shallowRef<LedgerRoom[] | null>(null);
const available = computed(() => (catalog.value ?? []).filter(room => !props.excluded?.includes(room.roomId)));
const failure = shallowRef<RequestFailure | null>(null);
const loading = ref(false);
const text = ref('');
const input = ref<HTMLInputElement>();
const listId = useId();
const cursor = ref(0);
const expanded = ref(false);
const active = ref(-1);
const genders = ref<Record<string, 'MALE' | 'FEMALE' | undefined>>({});
const parsed = computed(() => parseRooms(text.value, available.value));
const suggestions = computed(() => {
  if (!expanded.value || props.disabled) return [];
  const { query } = roomToken(text.value, cursor.value);
  if (parsed.value.rooms.some(room => roomLabel(room) === query)) return [];
  return suggestRooms(query, available.value);
});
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

function showOptions() {
  cursor.value = input.value?.selectionStart ?? text.value.length;
  active.value = -1;
  expanded.value = true;
}

function changeGender(roomId: string, event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  genders.value[roomId] = value === 'MALE' || value === 'FEMALE' ? value : undefined;
}

async function choose(room: LedgerRoom) {
  const replacement = replaceRoom(text.value, cursor.value, room);
  text.value = replacement.text;
  expanded.value = false;
  await nextTick();
  input.value?.focus();
  input.value?.setSelectionRange(replacement.cursor, replacement.cursor);
}

function navigate(event: KeyboardEvent) {
  if (event.isComposing || !suggestions.value.length) return;
  const room = suggestions.value[active.value];
  if (event.key === 'Escape') {
    expanded.value = false;
  } else if (event.key === 'Enter' && room) {
    void choose(room);
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const count = suggestions.value.length;
    active.value = event.key === 'ArrowDown' ? (active.value + 1) % count : active.value <= 0 ? count - 1 : active.value - 1;
    document.getElementById(listId + '-' + active.value)?.scrollIntoView({ block: 'nearest' });
  } else return;
  event.preventDefault();
  event.stopPropagation();
}

watch(text, () => { if (text.value.trim() && !failure.value) void load(); });
watch(() => props.allowManualFallback, allowed => { if (!allowed) manualFallback.value = false; });
watch([text, genders], () => emit('edited'), { deep: true });
watch([parsed, genders, failure], () => {
  model.value = text.value.trim() && !catalog.value
    ? { rooms: [], issue: { field: 'rooms', error: failure.value ? '房源读取失败，请重读房源或清空房号。' : '正在读取房源…' } }
    : roomSelection(parsed.value, genders.value);
}, { immediate: true, deep: true });
onScopeDispose(() => controller?.abort());
</script>

<template>
  <div v-if="session.has('rooms.summary.read')" class="ledger-fields">
    <div class="room-search">
      <label>房号
        <input ref="input" name="rooms" v-model="text" placeholder="输入楼栋或房号，多间用逗号分隔，可留空"
          role="combobox" aria-autocomplete="list" :aria-expanded="!!suggestions.length" :aria-controls="listId"
          :aria-activedescendant="suggestions[active] ? listId + '-' + active : undefined"
          autocomplete="off" :disabled="disabled" @focus="load(); showOptions()" @input="showOptions" @click="showOptions"
          @keydown="navigate" @blur="expanded = false" />
      </label>
      <ul v-show="suggestions.length" :id="listId" role="listbox" aria-label="匹配的房间" @mousedown.prevent>
        <li v-for="(room, index) in suggestions" :id="listId + '-' + index" :key="room.roomId"
          role="option" :aria-selected="index === active" @click="choose(room)">
          <span>{{ roomLabel(room) }}</span>
          <span>{{ stateLabels[room.state.baseState] }}{{ room.state.needsVerification ? ' · 待核对' : '' }}</span>
        </li>
      </ul>
    </div>
    <OutcomeNotice v-if="failure" :failure="failure" />
    <div v-if="failure"><el-button :disabled="disabled" @click="load">重读房源</el-button></div>
    <p v-if="loading" role="status">正在读取房源…</p>
    <template v-if="allowManualFallback">
      <p class="verification-note">设备模式楼栋请走设备制卡。设备离线且已在必达人工制卡时，可在此补登。</p>
      <label class="checkbox-label">
        <input name="manualFallback" v-model="manualFallback" type="checkbox" :disabled="disabled" @input.stop />设备离线，人工补登
      </label>
    </template>
    <template v-if="catalog">
      <div v-for="room in parsed.rooms" :key="room.roomId" class="ledger-actions">
        <label v-if="room.genderPolicy === 'ANY'">{{ roomLabel(room) }} 入住性别
          <select :name="'gender-' + room.roomId" :value="genders[room.roomId] ?? ''" :disabled="disabled" required
            @change="changeGender(room.roomId, $event)">
            <option value="">请选择</option>
            <option value="MALE">男</option>
            <option value="FEMALE">女</option>
          </select>
        </label>
        <span v-else>{{ roomLabel(room) }} · {{ genderLabels[room.genderPolicy] }}房</span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.room-search { position: relative; min-width: 0; }
.room-search ul {
  position: absolute;
  inset: 100% 0 auto;
  z-index: 2;
  margin: 2px 0;
  padding: 4px;
  max-height: min(30vh, 240px);
  overflow-y: auto;
  list-style: none;
  background: var(--temple-surface);
  border: 1px solid var(--temple-line);
  border-radius: var(--radius);
  box-shadow: var(--shadow-1);
}
.room-search li { display: flex; justify-content: space-between; gap: 8px; padding: 10px; cursor: pointer; }
.room-search li:hover, .room-search [aria-selected="true"] { background: var(--temple-blue-soft); }
.room-search li span:last-child { flex-shrink: 0; color: var(--temple-muted); }
</style>
