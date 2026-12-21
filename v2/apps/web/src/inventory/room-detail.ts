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

export function filterLedger(roomNumber: string, batch: Batch) {
  // 首页只接受表单筛选，房号可能跨楼重复，用到期日缩小范围后再按批次定位。
  const ledger = document.querySelector('.card-ledger');
  const form = ledger?.querySelector<HTMLFormElement>('form.ledger-filters');
  const search = form?.querySelector<HTMLInputElement>('.ledger-search input');
  if (!ledger || !form || !search) return;
  const advanced = form.querySelector('details');
  if (advanced) advanced.open = true;
  for (const input of [search, ...form.querySelectorAll<HTMLInputElement>('input[type=date]')]) {
    input.value = input === search ? roomNumber : batch.expiresOn;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  form.requestSubmit();
  const results = ledger.querySelector('[aria-label="房卡批次"]');
  if (!results) return;
  const observer = new MutationObserver(() => {
    if (results.getAttribute('aria-busy') === 'true') return;
    observer.disconnect();
    if (document.activeElement !== document.body) return;
    const row = results.querySelector(`[data-testid="ledger-batch-${batch.id}"]`);
    row?.querySelector<HTMLButtonElement>('button.el-button--primary, .ledger-row-collect')?.focus();
  });
  observer.observe(results, { attributes: true, attributeFilter: ['aria-busy'] });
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
