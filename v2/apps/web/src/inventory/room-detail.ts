import { onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue';
import { RoomResponseSchema, type FloorRoomsResponseSchema, type RoomDetail, type RoomCurrent } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../api';
import { taskStatusLabels } from '../tasks';

type Batch = NonNullable<RoomCurrent['stays'][number]['batch']>;

export function stayDates(stay: RoomCurrent['stays'][number]) {
  if (!stay.batch || !stay.departureOn) return `预计离店 ${stay.departureOn ?? '未登记'}`;
  // 续住可能改变离店日，最后一晚以住宿段为准。
  const lastNight = new Date(stay.departureOn + 'T00:00:00Z');
  lastNight.setUTCDate(lastNight.getUTCDate() - 1);
  return `住到 ${lastNight.toISOString().slice(5, 10)} 晚（${stay.departureOn.slice(5)} 离店）`;
}

export function cardBalance(batch: Pick<Batch, 'cardCount' | 'returnedCount' | 'rooms'>) {
  const remaining = batch.cardCount - batch.returnedCount;
  return (batch.rooms.length > 1 ? '整批' : '') + (remaining ? `未收 ${remaining} 张` : '已收齐');
}

export function batchLink(room: Pick<Summary, 'buildingId' | 'floorId' | 'id'>, batch: string) {
  return '/rooms?' + new URLSearchParams({ building: room.buildingId, floor: room.floorId, room: room.id, batch });
}

export function cleaningLabel(task: NonNullable<RoomCurrent['cleaning']>) {
  return `清扫${taskStatusLabels[task.status]} · ${task.assignee ? '负责人 ' + task.assignee : '尚未领取'}`;
}

type FloorRooms = ReturnType<typeof FloorRoomsResponseSchema.parse>;
type Summary = FloorRooms['rooms'][number];

export function useRoomDetail(
  floorData: Ref<FloorRooms | null>,
  businessDate: Ref<string>,
  canReadDetail: () => boolean,
  refreshSession: () => Promise<void>,
) {
  const selected = shallowRef<Summary | null>(null);
  const detail = shallowRef<RoomDetail | null>(null);
  const detailProblem = shallowRef<RequestFailure | null>(null);
  const detailLoading = ref(false);
  let controller: AbortController | null = null;

  async function loadDetail(id: string) {
    controller?.abort();
    controller = null;
    detailProblem.value = null;
    detailLoading.value = false;
    if (!canReadDetail()) return;

    const pending = new AbortController();
    const date = businessDate.value;
    controller = pending;
    detailLoading.value = !detail.value;
    const isCurrent = () => controller === pending && date === businessDate.value;
    try {
      const response = await request(`/api/rooms/${id}?date=${encodeURIComponent(date)}`, RoomResponseSchema, { signal: pending.signal });
      if (isCurrent()) detail.value = response.room;
    } catch (error: unknown) {
      if (!isCurrent()) return;
      const failure = toFailure(error);
      detailProblem.value = failure;
      if (failure.httpStatus === 401 || failure.httpStatus === 403) await refreshSession();
    } finally {
      if (controller === pending) {
        detailLoading.value = false;
        controller = null;
      }
    }
  }

  function openDetail(room: Summary) {
    selected.value = room;
    detail.value = null;
    return loadDetail(room.id);
  }

  function closeDetail() {
    controller?.abort();
    controller = null;
    selected.value = null;
    detail.value = null;
    detailProblem.value = null;
    detailLoading.value = false;
  }

  watch(floorData, (snapshot) => {
    const id = selected.value?.id;
    if (!snapshot || !id) return;
    const room = snapshot.rooms.find((item) => item.id === id);
    if (!room) {
      closeDetail();
      return;
    }
    selected.value = room;
    // Keep the closure form mounted so a background refresh preserves its draft.
    void loadDetail(id);
  });
  onScopeDispose(closeDetail);

  return { selected, detail, detailProblem, detailLoading, openDetail, closeDetail };
}
