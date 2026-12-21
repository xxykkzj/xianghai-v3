<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, shallowRef, useId, watch } from 'vue';
import { toFailure, type RequestFailure } from '../../api';
import { loadLedgerRooms } from '../../ledger/api';
import { parseRooms, replaceRoom, roomLabel, roomSelection, roomSuggestions, type LedgerRoom, type RoomSelection } from '../../ledger/form';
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
const excluded = computed(() => new Set(props.excluded));
const failure = shallowRef<RequestFailure | null>(null);
const loading = ref(false);
const loadingMessage = '正在读取房源，请等加载完成后再选房。';
const text = ref('');
const root = ref<HTMLDivElement>();
const input = ref<HTMLInputElement>();
const listId = useId();
const cursor = ref(0);
const expanded = ref(false);
const editing = ref(false);
const active = ref(-1);
const genders = ref<Record<string, 'MALE' | 'FEMALE' | undefined>>({});
const parsed = computed(() => parseRooms(text.value, catalog.value ?? [], excluded.value));
const choices = computed(() => roomSuggestions(text.value, cursor.value, catalog.value ?? [], excluded.value, parsed.value));
const suggestions = computed(() => expanded.value && !props.disabled ? choices.value.rooms : []);
const duplicateNotice = computed(() => {
  const room = expanded.value ? choices.value.duplicate : undefined;
  if (!room) return '';
  return excluded.value.has(room.roomId) ? '本批已登记 ' + roomLabel(room) + '。'
    : '已选 ' + roomLabel(room) + '，可继续输入其他房间。';
});
let controller: AbortController | undefined;
let blurTimer: ReturnType<typeof setTimeout> | undefined;
let listPointerActive = false;
let refocusing = false;

function clearBlurTimer() {
  if (blurTimer === undefined) return;
  clearTimeout(blurTimer);
  blurTimer = undefined;
}

function handleDocumentPointerDown(event: PointerEvent) {
  if (!root.value?.contains(event.target as Node | null)) {
    clearBlurTimer();
    expanded.value = false;
    editing.value = false;
  }
}

function releaseListPointer() {
  listPointerActive = false;
}

function handleListPointerDown(event: PointerEvent) {
  // 手机上滑动候选列表时输入框可能失焦，记下正在操作列表避免下拉提前收起。
  clearBlurTimer();
  listPointerActive = true;
  if (event.pointerType === 'mouse') event.preventDefault();
  window.addEventListener('pointerup', releaseListPointer, { once: true });
  window.addEventListener('pointercancel', releaseListPointer, { once: true });
}

function handleFocus() {
  clearBlurTimer();
  void load();
  if (!refocusing) showOptions();
}

function handleBlur(event: FocusEvent) {
  if (listPointerActive) return;
  const related = event.relatedTarget as Node | null;
  if (related && root.value?.contains(related)) return;
  clearBlurTimer();
  if (related) {
    expanded.value = false;
    editing.value = false;
    return;
  }
  // 触摸场景下 relatedTarget 常为空，延后收起以免打断刚触发的列表滑动或点击。
  blurTimer = setTimeout(() => {
    blurTimer = undefined;
    if (!listPointerActive && document.activeElement !== input.value) {
      expanded.value = false;
      editing.value = false;
    }
  }, 150);
}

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
  clearBlurTimer();
  cursor.value = input.value?.selectionStart ?? text.value.length;
  expanded.value = true;
  active.value = suggestions.value.length ? 0 : -1;
}

function changeGender(roomId: string, event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  genders.value[roomId] = value === 'MALE' || value === 'FEMALE' ? value : undefined;
}

async function choose(room: LedgerRoom) {
  clearBlurTimer();
  const replacement = replaceRoom(text.value, cursor.value, room);
  text.value = replacement.text;
  cursor.value = replacement.cursor;
  expanded.value = false;
  await nextTick();
  refocusing = true;
  input.value?.focus({ preventScroll: true });
  input.value?.setSelectionRange(replacement.cursor, replacement.cursor);
  refocusing = false;
}

function navigate(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === 'Enter') {
    const position = input.value?.selectionStart ?? text.value.length;
    if (position !== cursor.value) {
      cursor.value = position;
      active.value = suggestions.value.length ? 0 : -1;
    }
    if (loading.value || choices.value.duplicate) {
      expanded.value = true;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
  }
  if (!suggestions.value.length) return;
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

watch(suggestions, list => {
  active.value = list.length ? 0 : -1;
}, { immediate: true });
watch(expanded, open => {
  if (typeof document === 'undefined') return;
  if (open) document.addEventListener('pointerdown', handleDocumentPointerDown);
  else document.removeEventListener('pointerdown', handleDocumentPointerDown);
});
watch(text, () => { if (text.value.trim() && !failure.value) void load(); });
watch(() => props.allowManualFallback, allowed => { if (!allowed) manualFallback.value = false; });
watch([text, genders], () => emit('edited'), { deep: true });
watch([parsed, genders, failure, editing], () => {
  model.value = text.value.trim() && !catalog.value
    ? { rooms: [], issue: { field: 'rooms', error: failure.value ? '房源读取失败，请重读房源或清空房号。' : loadingMessage } }
    : roomSelection(parsed.value, genders.value, editing.value);
}, { immediate: true, deep: true });
onScopeDispose(() => {
  controller?.abort();
  clearBlurTimer();
  if (typeof document !== 'undefined') document.removeEventListener('pointerdown', handleDocumentPointerDown);
  if (typeof window !== 'undefined') {
    window.removeEventListener('pointerup', releaseListPointer);
    window.removeEventListener('pointercancel', releaseListPointer);
  }
});
</script>

<template>
  <div v-if="session.has('rooms.summary.read')" class="ledger-fields">
    <div ref="root" class="room-search">
      <label>房号
        <input ref="input" name="rooms" v-model="text" placeholder="输入楼栋或房号，多间用逗号分隔，可留空"
          role="combobox" aria-autocomplete="list" :aria-expanded="!!suggestions.length" :aria-controls="listId"
          :aria-activedescendant="suggestions[active] ? listId + '-' + active : undefined"
          autocomplete="off" :disabled="disabled" @focus="handleFocus" @input="editing = true; showOptions()" @click="showOptions"
          @keydown="navigate" @blur="handleBlur" />
      </label>
      <ul v-show="suggestions.length" :id="listId" role="listbox" aria-label="匹配的房间"
        @mousedown.prevent @pointerdown="handleListPointerDown">
        <li v-for="(room, index) in suggestions" :id="listId + '-' + index" :key="room.roomId"
          role="option" :aria-selected="index === active" @click="choose(room)">
          <span>{{ roomLabel(room) }}</span>
          <span>{{ stateLabels[room.state.baseState] }}{{ room.state.needsVerification ? ' · 待核对' : '' }}</span>
        </li>
      </ul>
    </div>
    <OutcomeNotice v-if="failure" :failure="failure" />
    <div v-if="failure"><el-button :disabled="disabled" @click="load">重读房源</el-button></div>
    <p v-if="loading" role="status">{{ loadingMessage }}</p>
    <p v-else-if="duplicateNotice" role="status">{{ duplicateNotice }}</p>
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
