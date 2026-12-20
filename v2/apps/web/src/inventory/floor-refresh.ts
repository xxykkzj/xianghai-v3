import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue';
import { FloorRoomsResponseSchema } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../api';
import { todayInShanghai } from './presentation';

const refreshTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

export function useFloorRefresh(floorId: Ref<string>, refreshSession: () => Promise<void>) {
  const businessDate = ref(todayInShanghai());
  let followsToday = true;
  const floorData = shallowRef<ReturnType<typeof FloorRoomsResponseSchema.parse> | null>(null);
  const floorProblem = shallowRef<RequestFailure | null>(null);
  const loading = ref(false);
  const updatedTime = computed(() => floorData.value ? refreshTime.format(new Date(floorData.value.generatedAt)) : '');
  let sequence = 0;
  let controller: AbortController | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;

  function resetFloor() {
    ++sequence;
    controller?.abort();
    controller = null;
    floorData.value = null;
    floorProblem.value = null;
    loading.value = false;
  }

  async function loadFloor() {
    const id = floorId.value;
    const date = businessDate.value;
    if (!id || !date) return;

    const current = ++sequence;
    controller?.abort();
    controller = new AbortController();
    loading.value = true;
    const isCurrent = () => current === sequence && id === floorId.value && date === businessDate.value;
    try {
      const response = await request(`/api/floors/${id}/rooms?date=${encodeURIComponent(date)}`, FloorRoomsResponseSchema, { signal: controller.signal });
      if (!isCurrent()) return;
      floorData.value = response;
      floorProblem.value = null;
      return response;
    } catch (error: unknown) {
      if (!isCurrent()) return;
      const failure = toFailure(error);
      floorProblem.value = failure;
      if (failure.httpStatus === 401 || failure.httpStatus === 403) await refreshSession();
    } finally {
      if (current === sequence) {
        loading.value = false;
        controller = null;
      }
    }
  }

  function refreshVisibleFloor() {
    if (document.visibilityState !== 'visible') return;
    if (followsToday) {
      const today = todayInShanghai();
      if (today !== businessDate.value) {
        businessDate.value = today;
        return;
      }
    }
    if (!loading.value) void loadFloor();
  }

  function selectBusinessDate(date: string) {
    followsToday = false;
    businessDate.value = date;
  }

  function handleVisibility() {
    if (document.visibilityState === 'visible') {
      timer ??= setInterval(refreshVisibleFloor, 30_000);
      refreshVisibleFloor();
    } else {
      clearInterval(timer);
      timer = undefined;
    }
  }

  function startAutoRefresh() {
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', refreshVisibleFloor);
    handleVisibility();
  }

  watch([floorId, businessDate], () => {
    resetFloor();
    void loadFloor();
  });
  onScopeDispose(() => {
    document.removeEventListener('visibilitychange', handleVisibility);
    window.removeEventListener('focus', refreshVisibleFloor);
    clearInterval(timer);
    resetFloor();
  });

  return { businessDate, selectBusinessDate, floorData, floorProblem, loading, updatedTime, loadFloor, resetFloor, startAutoRefresh };
}
