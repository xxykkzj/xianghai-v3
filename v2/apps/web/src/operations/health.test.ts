import { beforeEach, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope } from 'vue';
import { capabilitiesForRoles, operationsHealthSchema } from '@hms/contracts';
import { useOperationsHealth } from './health';
import { useSession } from '../stores/session';
import { RequestFailure } from '../api';
const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../api', async original => ({ ...(await original<typeof import('../api')>()), request: mocks.request }));
const health = operationsHealthSchema.parse({ operations: { backup: { lastSucceededAt: null, lastAttemptAt: null, lastState: null, due: true }, restore: { lastSucceededAt: null, lastAttemptAt: null, lastState: null, due: true }, alerts: ['BACKUP_MISSING', 'RESTORE_MISSING'], automaticDeletionEnabled: false, recoveryRequired: false }, outbox: [], stayRules: { unresolvedFailures: 0, latestFailureAt: null } });
beforeEach(() => { setActivePinia(createPinia()); useSession().session = { staff: { id: 'synthetic-admin', name: '合成管理员', status: 'ACTIVE' }, roles: ['ADMIN'], capabilities: capabilitiesForRoles(['ADMIN']), csrfToken: 'a'.repeat(32) }; mocks.request.mockReset(); });
it('OPS-03 OPS-04 刷新失败清除上次健康状态，成功重读后显示真实结果', async () => {
 mocks.request.mockResolvedValueOnce(health).mockRejectedValueOnce(new RequestFailure('unknown', 'NETWORK_INTERRUPTED', '读取失败')).mockResolvedValueOnce(health);
 const reader = useOperationsHealth(); await reader.refresh(); expect(reader.value.value?.operations.alerts).toEqual(['BACKUP_MISSING', 'RESTORE_MISSING']);
 await reader.refresh(); expect(reader.value.value).toBeNull(); expect(reader.failure.value?.code).toBe('NETWORK_INTERRUPTED');
 await reader.refresh(); expect(reader.value.value).toEqual(health); expect(reader.failure.value).toBeNull();
});
it('OPS-04 IAM-04 卸载中止运维读取，迟到的正常结果不能重新显示', async () => {
 let finish: (value: unknown) => void = () => {}; let signal: AbortSignal | undefined;
 mocks.request.mockImplementation((_url: string, _schema: unknown, input: {signal: AbortSignal}) => new Promise(resolve => { signal = input.signal; finish = resolve; }));
 const scope = effectScope(), reader = scope.run(() => useOperationsHealth()); if (!reader) throw new Error('scope missing');
 const pending = reader.refresh(); scope.stop(); expect(signal?.aborted).toBe(true); finish(health); await pending; expect(reader.value.value).toBeNull();
});
it('OPS-04 IAM-04 当前审计权限消失立即清除运行资料且不发新请求', async () => {
 mocks.request.mockResolvedValue(health);
 const scope = effectScope(), reader = scope.run(() => useOperationsHealth()); if (!reader) throw new Error('scope missing');
 await reader.refresh(); useSession().clear(); expect(reader.value.value).toBeNull(); await reader.refresh(); expect(mocks.request).toHaveBeenCalledTimes(1); scope.stop();
});
it('OPS-03 OPS-04 缺失状态或未知告警不伪造健康结果', () => {
 expect(operationsHealthSchema.safeParse({ outbox: [], stayRules: health.stayRules }).success).toBe(false);
 expect(operationsHealthSchema.safeParse({ ...health, operations: { ...health.operations, alerts: ['UNKNOWN_PRIVATE_TEXT'] } }).success).toBe(false);
 expect(operationsHealthSchema.safeParse({ ...health, operations: { ...health.operations, automaticDeletionEnabled: true } }).success).toBe(false);
});
