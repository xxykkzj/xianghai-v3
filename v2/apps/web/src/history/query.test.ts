import { createPinia, setActivePinia } from 'pinia';
import { effectScope } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { capabilitiesForRoles, type StayHistoryResponse } from '@hms/contracts';
import * as api from '../api';
import { useSearchPages } from '../people/search-pages';
import { useSession } from '../stores/session';
import { useStayHistoryReader } from './api';
import { canReadStayHistory, historyQuery } from './query';

const id = '00000000-0000-4000-8000-000000000001';
const response: StayHistoryResponse = {
  recognized: 'none', people: [], rooms: [], counts: { stay: 0, card_only: 0, other: 0 }, items: [], nextCursor: null,
};

function delayedResponse() {
  let resolve!: (value: StayHistoryResponse) => void;
  const promise = new Promise<StayHistoryResponse>(done => { resolve = done; });
  return { promise, resolve };
}

let scope: ReturnType<typeof effectScope>;
beforeEach(() => {
  setActivePinia(createPinia());
  const session = useSession();
  session.acceptLogin({
    staff: { id, name: '合成前台', status: 'ACTIVE' },
    roles: ['FRONT_DESK'], capabilities: capabilitiesForRoles(['FRONT_DESK']), csrfToken: 'synthetic-stay-history-csrf-token',
  }, session.epoch);
  scope = effectScope();
});

afterEach(() => {
  scope.stop();
  vi.restoreAllMocks();
});

describe('入住历史私密查询', () => {
  it('保留模糊词和房号前导零，精确查询仅使用所选记录 ID', () => {
    expect(historyQuery(' 东楼 0201 ', 'all')).toMatchObject({ q: '东楼 0201', mode: 'auto' });
    expect(historyQuery('合成同名', 'stay', { personId: id })).toMatchObject({ q: '', mode: 'person', personId: id });
    expect(historyQuery('0201', 'card_only', { roomId: id })).toMatchObject({ q: '', mode: 'room', roomId: id });
  });

  it('空白查询不发送请求', async () => {
    const request = vi.spyOn(api, 'request');
    const reader = scope.run(useStayHistoryReader)!;
    await reader.search(historyQuery('  ', 'all'));
    expect(request).not.toHaveBeenCalled();
    expect(reader.loading.value).toBe(false);
  });

  it('迟到的请求即使忽略取消信号也不能覆盖新结果', async () => {
    const old = delayedResponse();
    const latest = { ...response, recognized: 'room' as const };
    const request = vi.spyOn(api, 'request').mockReturnValueOnce(old.promise).mockResolvedValueOnce(latest);
    const reader = scope.run(useStayHistoryReader)!;
    const first = reader.search(historyQuery('合成姓名', 'all'));
    await reader.search(historyQuery('东楼0201', 'all'));
    const [url, , options] = request.mock.calls[0]!;
    expect(url).toBe('/api/people/stay-history/search');
    expect(options).toMatchObject({ method: 'POST', csrfToken: 'synthetic-stay-history-csrf-token', body: { q: '合成姓名' } });
    expect(options?.signal?.aborted).toBe(true);
    old.resolve(response);
    await first;
    expect(reader.value.value).toBe(latest);
    expect(reader.loading.value).toBe(false);
  });

  it('分页保留输入并按稳定事实 ID 去重', async () => {
    const row = (rowId: string): StayHistoryResponse['items'][number] => ({
      id: rowId, kind: 'card_only', person: null, room: null, actualCheckInAt: null, actualCheckOutAt: null,
      stay: null, reservation: null, move: null, batch: null, cards: [], status: null,
    });
    const request = vi.spyOn(api, 'request')
      .mockResolvedValueOnce({ ...response, items: [row('card:a')], nextCursor: 'next' })
      .mockResolvedValueOnce({ ...response, items: [row('card:a'), row('card:b')] });
    const pages = scope.run(() => useSearchPages(useStayHistoryReader(), page => page.items, page => page.nextCursor,
      () => canReadStayHistory(useSession().has)))!;
    await pages.search(historyQuery('合成', 'all'));
    await pages.more();
    expect(request.mock.calls[1]?.[2]?.body).toMatchObject({ q: '合成', after: 'next' });
    expect(pages.rows.value.map(item => item.id)).toEqual(['card:a', 'card:b']);
    expect(pages.next.value).toBeNull();
  });

  it('服务端拒绝时马上清除当前响应并重新检查会话', async () => {
    const session = useSession();
    const refresh = vi.spyOn(session, 'refresh').mockImplementation(async () => { session.clear(); });
    const request = vi.spyOn(api, 'request').mockResolvedValueOnce(response)
      .mockRejectedValueOnce(new api.RequestFailure('rejected', 'FORBIDDEN', '权限已撤销', undefined, 403));
    const reader = scope.run(useStayHistoryReader)!;
    await reader.search(historyQuery('合成', 'all'));
    expect(reader.value.value).toBe(response);
    await reader.search(historyQuery('合成', 'all'));
    expect(refresh).toHaveBeenCalledOnce();
    expect(reader.value.value).toBeNull();
    expect(reader.restricted.value).toBe(true);
    await reader.search(historyQuery('合成', 'all'));
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('会话变更后丢弃进行中的响应', async () => {
    const session = useSession();
    const old = delayedResponse();
    vi.spyOn(api, 'request').mockReturnValueOnce(old.promise);
    const reader = scope.run(useStayHistoryReader)!;
    const pending = reader.search(historyQuery('合成', 'all'));
    session.clear();
    old.resolve(response);
    await pending;
    expect(reader.value.value).toBeNull();
    expect(reader.loading.value).toBe(false);
  });
});
