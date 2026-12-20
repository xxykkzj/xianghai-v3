import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { ApprovalsResponseSchema, SessionResponseSchema, capabilitiesForRoles, type ApprovalSummary } from '@hms/contracts';
import { RequestFailure } from '../api';
import { useSession } from '../stores/session';
import { useApprovalPages } from './approval-pages';
const mock = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), request: mock.request }));
const scopes: ReturnType<typeof effectScope>[] = [];
const id = '00000000-0000-4000-8000-000000000001', secondId = '00000000-0000-4000-8000-000000000002';
function approval(value: string): ApprovalSummary {
  return ApprovalsResponseSchema.parse({ pendingCount: 1, approvals: [{ id: value, version: 1, instanceReference: `合成审批${value}`, templateId: 'synthetic', source: { state: 'AGREED', revokedAt: null }, processingState: 'NEEDS_ACTION', needsAttention: true, reservation: null, receivedAt: '2026-10-11T00:00:00Z', updatedAt: '2026-10-11T00:00:00Z', issueCounts: { blocking: 1, warning: 0 }, allowedActions: ['CORRECT'] }], nextCursor: null }).approvals[0]!;
}
function setup() { const scope = effectScope(); scopes.push(scope); return scope.run(useApprovalPages)!; }
beforeEach(() => { setActivePinia(createPinia()); mock.request.mockReset(); const session = useSession(); session.acceptLogin(SessionResponseSchema.parse({ staff: { id, name: '合成员工', status: 'ACTIVE' }, roles: ['ADMIN'], capabilities: capabilitiesForRoles(['ADMIN']), csrfToken: 'T'.repeat(43) }), session.epoch); });
afterEach(() => { scopes.splice(0).forEach(scope => scope.stop()); });

it('APR-02 新筛选失败不展示旧审批或携旧游标请求新条件', async () => {
  const pages = setup();
  mock.request.mockResolvedValueOnce({ approvals: [approval(id)], nextCursor: 'old-cursor' });
  await pages.search({ state: '', attention: false });
  mock.request.mockRejectedValueOnce(new RequestFailure('unknown', 'CONNECTION_INTERRUPTED', '合成读取失败'));
  await pages.search({ state: 'IGNORED', attention: true });
  expect(pages.rows.value).toEqual([]);
  expect(pages.next.value).toBeNull();
  expect(pages.succeeded.value).toBe(false);
  expect(pages.failure.value?.code).toBe('CONNECTION_INTERRUPTED');
  await pages.more();
  expect(mock.request).toHaveBeenCalledTimes(2);
  expect(mock.request.mock.calls[1]?.[0]).toBe('/api/approvals?limit=50&state=IGNORED&needsAttention=true');
});
it('APR-02 旧翻页晚到不能混入新筛选，完整id累计且不改变服务端顺序', async () => {
  const pages = setup();
  mock.request.mockResolvedValueOnce({ approvals: [approval(id)], nextCursor: 'old-cursor' });
  await pages.search({ state: '', attention: false });
  let finish: (value: unknown) => void = () => {};
  mock.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const oldMore = pages.more();
  mock.request.mockResolvedValueOnce({ approvals: [approval(secondId)], nextCursor: 'new-cursor' });
  await pages.search({ state: 'NEEDS_ACTION', attention: true });
  finish({ approvals: [approval(id)], nextCursor: null });
  await oldMore;
  expect(pages.rows.value.map(row => row.id)).toEqual([secondId]);
  expect(pages.next.value).toBe('new-cursor');
  mock.request.mockResolvedValueOnce({ approvals: [approval(secondId), approval(id)], nextCursor: null });
  await pages.more();
  expect(mock.request.mock.calls[3]?.[0]).toBe('/api/approvals?limit=50&state=NEEDS_ACTION&needsAttention=true&cursor=new-cursor');
  expect(pages.rows.value.map(row => row.id)).toEqual([secondId, id]);
});
it('APR-02 IAM-04 撤岗同步清空已读审批，失权后迟到页无效', async () => {
  const pages = setup();
  mock.request.mockResolvedValueOnce({ approvals: [approval(id)], nextCursor: 'cursor' });
  await pages.search({ state: '', attention: false });
  let finish: (value: unknown) => void = () => {};
  mock.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const pending = pages.more();
  useSession().clear();
  expect(pages.rows.value).toEqual([]);
  expect(pages.next.value).toBeNull();
  finish({ approvals: [approval(secondId)], nextCursor: null });
  await pending;
  expect(pages.rows.value).toEqual([]);
});
