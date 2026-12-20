import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope } from 'vue';
import { capabilitiesForRoles, type SessionDto } from '@hms/contracts';
import { RequestFailure } from '../api';
import { useSession } from '../stores/session';
import { auditTarget, useAuditTrail } from './audit';
const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../api', async original => ({ ...(await original<typeof import('../api')>()), request: mocks.request }));
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const person = { entityType: 'person', id: id(1) };
const event = (n: number) => ({ id: id(n), actor_id: id(2), action: 'people.viewed', entity_type: 'person', entity_id: id(1), before_after: {}, request_id: id(3), occurred_at: '2026-10-01T01:00:00Z', recorded_at: '2026-10-01T01:00:00Z' });
const staff = { staff: [{ id: id(2), name: '合成管理员', enabled: true, roles: ['ADMIN'] }] };
const login = (): SessionDto => ({ staff: { id: id(2), name: '合成管理员', status: 'ACTIVE' }, roles: ['ADMIN'], capabilities: capabilitiesForRoles(['ADMIN']), csrfToken: 'a'.repeat(32) });
beforeEach(() => { setActivePinia(createPinia()); useSession().session = login(); mocks.request.mockReset(); });
afterEach(() => vi.restoreAllMocks());
it('OPS-01 AUD-01 查询只接受已定义的实体和编号，不把任意文字放入请求路径', () => {
 expect(auditTarget('person', id(1))).toEqual(person);
 expect(auditTarget('notification_settings', 'singleton')).toEqual({ entityType: 'notification_settings', id: 'singleton' });
 expect(auditTarget('person', '合成私密正文')).toBeNull();
 expect(auditTarget('../people', id(1))).toBeNull();
 expect(auditTarget('notification_template', 'UNKNOWN')).toBeNull();
});
it('OPS-01 AUD-01 每页100条按游标追加，交叠记录不重复并明确到达末页', async () => {
 const first = Array.from({ length: 100 }, (_, n) => event(n + 10));
 mocks.request.mockImplementation(async (url: string) => url === '/api/staff' ? staff : url.includes('?after=') ? { events: [event(109), event(110)], nextCursor: null } : { events: first, nextCursor: id(109) });
 const reader = useAuditTrail(); await reader.load(person);
 expect(reader.events.value).toHaveLength(100); expect(reader.actorName(id(2))).toBe('合成管理员');
 await reader.more();
 expect(reader.events.value).toHaveLength(101); expect(new Set(reader.events.value.map(value => value.id)).size).toBe(101);
 expect(reader.nextCursor.value).toBeNull(); expect(reader.loaded.value).toBe(true);
 expect(mocks.request).toHaveBeenCalledWith('/api/audit/person/'+id(1)+'?after='+id(109), expect.anything(), expect.objectContaining({ signal: expect.any(AbortSignal) }));
});
it('OPS-01 AUD-01 失败的续页保留已读记录且不跳过游标，重新读取同页后可继续', async () => {
 mocks.request.mockImplementation(async (url: string) => url === '/api/staff' ? staff : { events: [event(10)], nextCursor: id(10) });
 const reader = useAuditTrail(); await reader.load(person);
 mocks.request.mockRejectedValueOnce(new RequestFailure('unknown', 'NETWORK_INTERRUPTED', '合成读取失败'));
 await reader.more(); expect(reader.events.value).toHaveLength(1); expect(reader.nextCursor.value).toBe(id(10)); expect(reader.failure.value?.code).toBe('NETWORK_INTERRUPTED');
 mocks.request.mockResolvedValueOnce({ events: [event(11)], nextCursor: null });
 await reader.more(); expect(reader.events.value).toHaveLength(2); expect(reader.failure.value).toBeNull();
});
it('OPS-01 AUD-01 服务器重复游标不能制造无限分页或追加未确认页', async () => {
 mocks.request.mockImplementation(async (url: string) => url === '/api/staff' ? staff : { events: [event(10)], nextCursor: id(10) });
 const reader = useAuditTrail(); await reader.load(person); await reader.more();
 expect(reader.events.value).toHaveLength(1); expect(reader.failure.value?.code).toBe('RESPONSE_UNRECOGNIZED');
});
it('OPS-01 AUD-01 新查询取消旧读取，迟到结果不能混入另一对象', async () => {
 let finish: (value: unknown) => void = () => {}; let oldSignal: AbortSignal | undefined;
 mocks.request.mockImplementation((url: string, _schema: unknown, input: {signal: AbortSignal}) => {
  if (url === '/api/staff') return Promise.resolve(staff);
  if (url.endsWith(id(1))) { oldSignal = input.signal; return new Promise(resolve => { finish = resolve; }); }
  return Promise.resolve({ events: [event(20)], nextCursor: null });
 });
 const reader = useAuditTrail(), old = reader.load(person);
 await reader.load({ entityType: 'person', id: id(4) });
 expect(oldSignal?.aborted).toBe(true); finish({ events: [event(10)], nextCursor: null }); await old;
 expect(reader.events.value.map(value => value.id)).toEqual([id(20)]);
});
it('OPS-01 AUD-01 IAM-04 会话变更立即清空分页和员工姓名，迟到响应不能恢复', async () => {
 let finish: (value: unknown) => void = () => {};
 mocks.request.mockImplementation((url: string) => url === '/api/staff' ? Promise.resolve(staff) : new Promise(resolve => { finish = resolve; }));
 const scope = effectScope(), reader = scope.run(() => useAuditTrail()); if (!reader) throw new Error('scope missing');
 const pending = reader.load(person); useSession().clear(); finish({ events: [event(10)], nextCursor: null }); await pending;
 expect(reader.events.value).toEqual([]); expect(reader.actorName(id(2))).toBe('员工资料不可用'); expect(reader.loaded.value).toBe(false); scope.stop();
});
it('OPS-01 AUD-01 页面卸载中止请求并丢弃所有已读资料', async () => {
 let finish: (value: unknown) => void = () => {}; let signal: AbortSignal | undefined;
 mocks.request.mockImplementation((url: string, _schema: unknown, input: { signal: AbortSignal }) => url === '/api/staff' ? Promise.resolve(staff) : new Promise(resolve => { signal = input.signal; finish = resolve; }));
 const scope = effectScope(), reader = scope.run(() => useAuditTrail()); if (!reader) throw new Error('scope missing');
 const pending = reader.load(person); scope.stop(); expect(signal?.aborted).toBe(true);
 finish({ events: [event(10)], nextCursor: null }); await pending; expect(reader.events.value).toEqual([]);
});
it('OPS-01 AUD-01 IAM-04 无员工读取权限不请求姓名目录，审计权限失效清除历史', async () => {
 useSession().session = { ...login(), capabilities: ['audit.read'] };
 mocks.request.mockResolvedValue({ events: [event(10)], nextCursor: null });
 const scope = effectScope(), reader = scope.run(() => useAuditTrail()); if (!reader) throw new Error('scope missing');
 await reader.load(person); expect(mocks.request).toHaveBeenCalledTimes(1); expect(reader.actorName(id(2))).toBe('员工资料不可用'); expect(reader.actorName(null)).toBe('系统处理');
 useSession().session = { ...login(), capabilities: [] };
 expect(reader.events.value).toEqual([]); scope.stop();
});
it('OPS-01 AUD-01 刷新员工目录失败不沿用上次姓名，审计页仍可显示安全事实', async () => {
 mocks.request.mockImplementation(async (url: string) => url === '/api/staff' ? staff : { events: [event(10)], nextCursor: null });
 const reader = useAuditTrail(); await reader.load(person); expect(reader.actorName(id(2))).toBe('合成管理员');
 mocks.request.mockImplementation(async (url: string) => { if (url === '/api/staff') throw new RequestFailure('unknown', 'NETWORK_INTERRUPTED', '合成读取失败'); return { events: [event(10)], nextCursor: null }; });
 await reader.load(person); expect(reader.actorName(id(2))).toBe('员工资料不可用'); expect(reader.staffFailure.value?.code).toBe('NETWORK_INTERRUPTED'); expect(reader.events.value).toHaveLength(1);
});
