import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import type { FloorRoomsResponseSchema } from '@hms/contracts';
import { request, RequestFailure } from '../api';
import { useFloorRefresh } from './floor-refresh';

vi.mock('../api', async (original) => ({ ...(await original<typeof import('../api')>()), request: vi.fn() }));

type FloorRooms = ReturnType<typeof FloorRoomsResponseSchema.parse>;
const floorA = '20000000-0000-4000-8000-000000000001';
const floorB = '20000000-0000-4000-8000-000000000002';
const date = '2026-12-20';
const read = vi.mocked(request);
let scope: ReturnType<typeof effectScope>;
let page: EventTarget & { visibilityState: DocumentVisibilityState };
let browser: EventTarget;

function snapshot(id: string, generatedAt = '2026-12-19T16:04:05Z'): FloorRooms {
  return {
    floor: { id, name: '合成楼层', version: 1, archived: false, buildingId: '10000000-0000-4000-8000-000000000001', sortOrder: 0, planAsset: null },
    query: { floorId: id, businessDate: date }, generatedAt, rooms: [],
    totals: {
      rooms: 0, utilityRooms: 0, beds: 0, people: 0, occupiedBeds: 0, heldBeds: 0,
      unknownPeopleRooms: 0, knownPeople: 0, knownOccupiedBeds: 0, unknownOccupiedBedRooms: 0,
      closed: 0, inHouse: 0, needsCleaning: 0, held: 0, available: 0, needsVerification: 0,
    },
  };
}

function model() {
  const floorId = ref(floorA);
  const refreshSession = vi.fn(async () => {});
  const view = scope.run(() => useFloorRefresh(floorId, ref(date), refreshSession))!;
  view.startAutoRefresh();
  return { floorId, refreshSession, ...view };
}

function visibility(value: DocumentVisibilityState) {
  page.visibilityState = value;
  page.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.useFakeTimers();
  scope = effectScope();
  page = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
  browser = new EventTarget();
  vi.stubGlobal('document', page);
  vi.stubGlobal('window', browser);
  read.mockReset().mockResolvedValue(snapshot(floorA));
});

afterEach(() => {
  scope.stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('隐藏时不轮询，可见时立即重读并每 30 秒刷新，恢复焦点时也重读', async () => {
  page.visibilityState = 'hidden';
  model();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(vi.getTimerCount()).toBe(0);
  expect(read).not.toHaveBeenCalled();

  visibility('visible');
  expect(read).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(29_999);
  expect(read).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(read).toHaveBeenCalledTimes(2);

  browser.dispatchEvent(new Event('focus'));
  expect(read).toHaveBeenCalledTimes(3);
  visibility('hidden');
  browser.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(vi.getTimerCount()).toBe(0);
  expect(read).toHaveBeenCalledTimes(3);

  visibility('visible');
  expect(read).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(read).toHaveBeenCalledTimes(5);
  scope.stop();
  browser.dispatchEvent(new Event('focus'));
  visibility('visible');
  await vi.advanceTimersByTimeAsync(30_000);
  expect(vi.getTimerCount()).toBe(0);
  expect(read).toHaveBeenCalledTimes(5);
});

it.each(['成功', '失败'])('INV-05 切换楼层后丢弃迟到的旧楼层%s结果', async (outcome) => {
  let resolveOld!: (value: FloorRooms) => void;
  let rejectOld!: (reason: unknown) => void;
  const old = new Promise<FloorRooms>((resolve, reject) => {
    resolveOld = resolve;
    rejectOld = reject;
  });
  const latest = snapshot(floorB, '2026-12-19T16:05:30Z');
  read.mockResolvedValueOnce(snapshot(floorA)).mockReturnValueOnce(old).mockResolvedValueOnce(latest);
  const view = model();
  await vi.advanceTimersByTimeAsync(30_000);
  const staleSignal = read.mock.calls[1]?.[2]?.signal;
  expect(staleSignal?.aborted).toBe(false);

  view.floorId.value = floorB;
  await nextTick();
  expect(read).toHaveBeenLastCalledWith(`/api/floors/${floorB}/rooms?date=${date}`, expect.anything(), expect.anything());
  expect(staleSignal?.aborted).toBe(true);
  if (outcome === '成功') resolveOld(snapshot(floorA, '2026-12-19T16:05:32Z'));
  else rejectOld(new RequestFailure('rejected', 'FORBIDDEN', '合成拒绝', undefined, 403));
  await vi.advanceTimersByTimeAsync(0);

  expect(view.floorData.value).toBe(latest);
  expect(view.updatedTime.value).toBe('00:05:30');
  expect(view.floorProblem.value).toBeNull();
  expect(view.refreshSession).not.toHaveBeenCalled();
});

it('刷新失败时保留原楼层和更新时间，成功后清除错误', async () => {
  const original = snapshot(floorA);
  const failure = new Error('合成断线');
  const latest = snapshot(floorA, '2026-12-19T16:05:05Z');
  read.mockResolvedValueOnce(original).mockRejectedValueOnce(failure).mockResolvedValueOnce(latest);
  const view = model();

  await vi.advanceTimersByTimeAsync(30_000);
  expect(view.floorData.value).toBe(original);
  expect(view.updatedTime.value).toBe('00:04:05');
  expect(view.floorProblem.value).not.toBeNull();

  await vi.advanceTimersByTimeAsync(30_000);
  expect(view.floorData.value).toBe(latest);
  expect(view.updatedTime.value).toBe('00:05:05');
  expect(view.floorProblem.value).toBeNull();
});
