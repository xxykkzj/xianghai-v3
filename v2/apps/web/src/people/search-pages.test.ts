import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { effectScope, ref, shallowRef } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { capabilitiesForRoles, SessionResponseSchema } from '@hms/contracts';
import { useSession } from '../stores/session';
import { useSearchPages } from './search-pages';

type Query = { query: string; after?: string };
type Row = { id: string; name: string };
type Page = { items: Row[]; nextCursor: string | null };
const scopes: ReturnType<typeof effectScope>[] = [];
const first = { id: '00000000-0000-4000-8000-000000000001', name: '合成第一客' };
const second = { id: '00000000-0000-4000-8000-000000000002', name: '合成第二客' };
function setup() {
  const reader = { value: shallowRef<Page | null>(null), loading: ref(false), search: vi.fn<(input: Query) => Promise<void>>() };
  const scope = effectScope(); scopes.push(scope);
  const pages = scope.run(() => useSearchPages(reader, page => page.items, page => page.nextCursor, () => useSession().has('people.read')))!;
  return { reader, pages, scope };
}
beforeEach(() => {
  setActivePinia(createPinia());
  const session = useSession();
  session.acceptLogin(SessionResponseSchema.parse({ staff: { id: first.id, name: '合成员工', status: 'ACTIVE' }, roles: ['ADMIN'], capabilities: capabilitiesForRoles(['ADMIN']), csrfToken: 'T'.repeat(43) }), session.epoch);
});
afterEach(() => { scopes.splice(0).forEach(scope => scope.stop()); });

it('PPL-01 PPL-02 私密搜索reader返回void，真实游标累计并按完整id去重', async () => {
  const { reader, pages } = setup();
  reader.search.mockImplementationOnce(async () => { reader.value.value = { items: [first], nextCursor: first.id }; });
  await pages.search({ query: '合成客' });
  reader.search.mockImplementationOnce(async () => { reader.value.value = { items: [first, second], nextCursor: null }; });
  await pages.more();
  expect(reader.search.mock.calls).toEqual([[{ query: '合成客' }], [{ query: '合成客', after: first.id }]]);
  expect(pages.rows.value).toEqual([first, second]);
  expect(pages.next.value).toBeNull();
  expect(pages.succeeded.value).toBe(true);
});
it('PPL-01 PPL-02 新搜索失败清除旧结果和游标，不能继续旧筛选的下一页', async () => {
  const { reader, pages } = setup();
  reader.search.mockImplementationOnce(async () => { reader.value.value = { items: [first], nextCursor: first.id }; });
  await pages.search({ query: '旧查询' });
  reader.search.mockImplementationOnce(async () => { reader.value.value = null; });
  await pages.search({ query: '新查询' });
  await pages.more();
  expect(pages.rows.value).toEqual([]);
  expect(pages.next.value).toBeNull();
  expect(pages.succeeded.value).toBe(false);
  expect(reader.search).toHaveBeenCalledTimes(2);
});
it('PPL-01 PPL-02 旧查询迟到返回void时不能采用较新reader快照', async () => {
  const { reader, pages } = setup();
  let finish: () => void = () => {};
  reader.search.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const old = pages.search({ query: '旧查询' });
  reader.search.mockImplementationOnce(async () => { reader.value.value = { items: [second], nextCursor: second.id }; });
  await pages.search({ query: '新查询' });
  finish();
  expect(await old).toBe(false);
  expect(pages.rows.value).toEqual([second]);
  expect(pages.next.value).toBe(second.id);
});
it('PPL-01 PPL-02 正在翻旧查询时新筛选胜出，不混入新快照或旧页', async () => {
  const { reader, pages } = setup();
  reader.search.mockImplementationOnce(async () => { reader.value.value = { items: [first], nextCursor: first.id }; });
  await pages.search({ query: '旧查询' });
  let finish: () => void = () => {};
  reader.search.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const oldMore = pages.more();
  reader.search.mockImplementationOnce(async () => { reader.value.value = { items: [second], nextCursor: null }; });
  await pages.search({ query: '新查询' });
  finish();
  expect(await oldMore).toBe(false);
  expect(pages.rows.value).toEqual([second]);
  expect(pages.next.value).toBeNull();
});
it('PPL-01 PPL-02 下一页读取失败保留同筛选已读行，可用原游标重试', async () => {
  const { reader, pages } = setup();
  reader.search.mockImplementationOnce(async () => { reader.value.value = { items: [first], nextCursor: first.id }; });
  await pages.search({ query: '当前查询' });
  reader.search.mockImplementationOnce(async () => { reader.value.value = null; });
  expect(await pages.more()).toBe(false);
  expect(pages.rows.value).toEqual([first]);
  expect(pages.next.value).toBe(first.id);
});
it('IAM-04 失权或卸载同步清除累计资料，迟到结果不能恢复', async () => {
  const { reader, pages, scope } = setup();
  reader.search.mockImplementationOnce(async () => { reader.value.value = { items: [first], nextCursor: first.id }; });
  await pages.search({ query: '合成客' });
  let finish: () => void = () => {};
  reader.search.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const pending = pages.more();
  useSession().clear();
  expect(pages.rows.value).toEqual([]);
  expect(pages.next.value).toBeNull();
  reader.value.value = { items: [second], nextCursor: second.id };
  finish();
  expect(await pending).toBe(false);
  expect(pages.rows.value).toEqual([]);
  scope.stop();
  await pages.search({ query: '不能读取' });
  expect(reader.search).toHaveBeenCalledTimes(2);
});
