<script setup lang="ts">
import { computed, ref, shallowRef, useId, watch } from 'vue';
import type { StayHistoryResponse, StayHistorySearch } from '@hms/contracts';
import { useSession } from '../../stores/session';
import { useSearchPages } from '../../people/search-pages';
import { useStayHistoryReader } from '../../history/api';
import { canReadStayHistory, hasHistoryQuery, historyQuery, type HistoryTarget } from '../../history/query';
import { historyPhone, historyRoom, stayHistoryKindLabel } from '../../history/results';
import OutcomeNotice from '../OutcomeNotice.vue';
import EmptyState from '../ui/EmptyState.vue';
import StayHistoryResults from './StayHistoryResults.vue';

const props = defineProps<{ target?: HistoryTarget; refreshRevision?: number }>();
const session = useSession();
const reader = useStayHistoryReader();
const canRead = () => canReadStayHistory(session.has);
const { rows, next, succeeded, search, more } = useSearchPages(reader, page => page.items, page => page.nextCursor, canRead);
const q = ref('');
const candidate = shallowRef<HistoryTarget>();
const kind = ref<StayHistorySearch['kind']>('all');
const summary = shallowRef<Pick<StayHistoryResponse, 'people' | 'rooms' | 'counts' | 'recognized'> | null>(null);
const target = computed(() => props.target ?? candidate.value);
const personId = computed(() => target.value && 'personId' in target.value ? target.value.personId : undefined);
const roomId = computed(() => target.value && 'roomId' in target.value ? target.value.roomId : undefined);
const query = computed(() => historyQuery(q.value, kind.value, personId.value ? { personId: personId.value }
  : roomId.value ? { roomId: roomId.value } : undefined));
const inputId = useId(), heading = useId();
const { failure, loading, restricted } = reader;
const ready = ref(false), pending = ref(false);
let applied: StayHistorySearch | undefined;
let searchVersion = 0;
const filters = computed(() => [
  { kind: 'all', label: '全部', count: (summary.value?.counts.stay ?? 0) + (summary.value?.counts.card_only ?? 0) + (summary.value?.counts.other ?? 0) },
  ...(['stay', 'card_only', 'other'] as const).filter(key => key !== 'other' || summary.value?.counts.other).map(key => ({
    kind: key, label: stayHistoryKindLabel[key], count: summary.value?.counts[key] ?? 0,
  })),
] satisfies { kind: StayHistorySearch['kind']; label: string; count: number }[]);
const selectedLabel = ref('');
const historyHeading = ref<HTMLElement | null>(null);
function personLabel(person: StayHistoryResponse['people'][number]) {
  const identify = (value: typeof person) => [historyPhone(value.maskedPhone), value.maskedDocument].filter(Boolean).join(' · ');
  const identity = identify(person);
  const duplicate = summary.value?.people.some(other => other.id !== person.id && other.name === person.name && identify(other) === identity);
  return [person.name, identity, !identity || duplicate ? person.id.slice(-8) : null].filter(Boolean).join(' · ');
}
function choose(value: HistoryTarget, label: string) {
  selectedLabel.value = label;
  candidate.value = value;
}

function openFromLedger(search: string | { roomId: string; label: string }) {
  if (!canRead() || props.target) return;
  kind.value = 'all';
  if (typeof search === 'string') {
    q.value = search;
    candidate.value = undefined;
    selectedLabel.value = '';
  } else {
    q.value = '';
    choose({ roomId: search.roomId }, search.label);
  }
  // 条件变更由查询监听处理。只有已经结束的同一查询需要主动重读。
  if (applied && applied === query.value && !pending.value) void loadFirstPage(applied);
  historyHeading.value?.focus();
}

defineExpose({ openFromLedger });

function edit(event: Event) {
  q.value = (event.target as HTMLInputElement).value;
  candidate.value = undefined;
  selectedLabel.value = '';
  kind.value = 'all';
}

async function loadFirstPage(input: StayHistorySearch) {
  applied = input;
  const current = ++searchVersion;
  ready.value = false;
  pending.value = true;
  const accepted = await search(input);
  if (current !== searchVersion || query.value !== input) return;
  pending.value = false;
  if (!accepted || !reader.value.value) return;
  const { people, rooms, counts, recognized } = reader.value.value;
  summary.value = { people, rooms, counts, recognized };
  ready.value = true;
}

watch(query, (input, previous, cleanup) => {
  const sameSearch = previous && input.q === previous.q && input.personId === previous.personId && input.roomId === previous.roomId;
  if (!sameSearch) summary.value = null;
  ready.value = false;
  reader.reset();
  if (!canRead() || !hasHistoryQuery(input)) {
    applied = undefined;
    pending.value = false;
    void search(input);
    return;
  }
  pending.value = true;
  const timer = setTimeout(() => void loadFirstPage(input), sameSearch || target.value ? 0 : 180);
  cleanup(() => clearTimeout(timer));
}, { immediate: true });

watch(() => props.refreshRevision, () => {
  // 新输入等原定的防抖查询，回执只重查已发出的查询。
  if (applied && applied === query.value && canRead()) void loadFirstPage(applied);
});
</script>

<template>
  <section v-if="canRead()" class="history-search inventory-panel" :aria-labelledby="heading" data-testid="stay-history-search">
    <h2 :id="heading" ref="historyHeading" tabindex="-1">入住历史</h2>
    <div v-if="!props.target" class="history-input">
      <label :for="inputId">搜索姓名或楼栋房号</label>
      <input :id="inputId" :value="q" autocomplete="off" maxlength="200" placeholder="如 东楼0201" type="search" @input="edit">
    </div>
    <div v-if="!restricted && summary" class="history-controls">
      <div v-if="candidate" class="history-buttons">
        <span>{{ selectedLabel }}</span>
        <el-button size="small" @click="candidate = undefined; selectedLabel = ''">取消限定</el-button>
      </div>
      <template v-else-if="!props.target">
        <div v-if="summary.people.length > 1 || (summary.recognized === 'mixed' && summary.people.length)" class="history-buttons" aria-label="匹配客档">
          <span>选择客档</span>
          <el-button v-for="person in summary.people" :key="person.id" size="small"
            @click="choose({ personId: person.id }, personLabel(person))">
            {{ personLabel(person) }}
          </el-button>
        </div>
        <div v-if="summary.rooms.length > 1 || (summary.recognized === 'mixed' && summary.rooms.length)" class="history-buttons" aria-label="匹配房间">
          <span>选择房间</span>
          <el-button v-for="room in summary.rooms" :key="room.id" size="small"
            @click="choose({ roomId: room.id }, historyRoom(room))">{{ historyRoom(room) }}</el-button>
        </div>
      </template>
      <div class="history-buttons" role="group" aria-label="记录类型">
        <el-button v-for="filter in filters" :key="filter.kind" size="small" :type="kind === filter.kind ? 'primary' : 'default'"
          :aria-pressed="kind === filter.kind" @click="kind = filter.kind">{{ filter.label }} {{ filter.count }}</el-button>
      </div>
    </div>
    <OutcomeNotice v-if="failure" :failure="failure" />
    <p v-if="pending && !failure" role="status">正在查询入住历史…</p>
    <template v-if="!restricted && ready && succeeded">
      <StayHistoryResults v-if="rows.length" :rows="rows" :more="Boolean(next)" :loading="loading" :compact="Boolean(props.target && roomId)" @load-more="more" />
      <EmptyState v-else text="没有符合条件的入住或领卡记录。" />
    </template>
  </section>
</template>

<style scoped>
.history-search { display: grid; gap: 12px; min-width: 0; }
.history-search h2 { margin: 0; }
.history-input, .history-controls { display: grid; gap: 8px; }
.history-input input { width: min(100%, 32rem); min-height: 36px; padding: 4px 8px; font: inherit; }
.history-buttons { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.history-buttons :deep(.el-button + .el-button) { margin-left: 0; }
</style>
