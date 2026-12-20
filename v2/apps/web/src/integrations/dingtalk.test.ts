import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope } from 'vue';
import { useDingTalkLogin } from './dingtalk';
import { useSession } from '../stores/session';
import { RequestFailure } from '../api';
const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../api', async (original) => ({ ...(await original<typeof import('../api')>()), request: mocks.request }));
const id = '00000000-0000-4000-8000-000000000099',
    state = 's'.repeat(32),
    body = { challengeId: id, state, code: 'synthetic-code-only' };
const dto = {
    staff: { id: '00000000-0000-4000-8000-000000000002', name: '合成前台', status: 'ACTIVE' as const },
    roles: ['FRONT_DESK' as const],
    capabilities: ['session.read' as const],
    csrfToken: 'synthetic-csrf-only',
};
let storage: Map<string, string>;
beforeEach(() => {
    setActivePinia(createPinia());
    mocks.request.mockReset();
    storage = new Map();
    vi.stubGlobal('sessionStorage', {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
    });
});
afterEach(() => vi.unstubAllGlobals());
it('IAM-01 IAM-02 只保存挑战UUID，交换与授权码均不进入浏览器存储', async () => {
    const done = vi.fn(async () => {}),
        login = useDingTalkLogin(done);
    mocks.request.mockImplementationOnce(
        async (_url: unknown, _schema: unknown, options: { idempotencyKey: string }) => ({
            challenge: {
                id: options.idempotencyKey,
                flow: 'H5_SILENT',
                state,
                expiresAt: '2027-01-01T00:00:00Z',
                authorizationUrl: null,
            },
        }),
    );
    const challenge = await login.challenge('H5_SILENT');
    expect(challenge).not.toBeNull();
    expect([...storage.values()]).toEqual([challenge?.id]);
    expect(JSON.stringify([...storage])).not.toContain(state);
    mocks.request.mockResolvedValueOnce({ state: 'AUTHENTICATED', session: dto });
    await login.exchange(body);
    expect(done).toHaveBeenCalledOnce();
    expect(useSession().session?.staff.name).toBe('合成前台');
    expect(storage.size).toBe(0);
});
it('IAM-01 重放只提示重新认证，不把无凭据回执当作登录成功', async () => {
    const done = vi.fn(async () => {}),
        login = useDingTalkLogin(done);
    mocks.request.mockResolvedValueOnce({ state: 'REAUTHENTICATE', message: '请重新发起钉钉登录。' });
    await login.exchange(body);
    expect(done).not.toHaveBeenCalled();
    expect(useSession().session).toBeNull();
    expect(login.failure.value?.code).toBe('DINGTALK_REAUTHENTICATE');
});
it('IAM-04 注销或页面卸载后的迟到交换结果不能恢复身份', async () => {
    let finish: (value: unknown) => void = () => {};
    mocks.request.mockReturnValueOnce(
        new Promise((resolve) => {
            finish = resolve;
        }),
    );
    const done = vi.fn(async () => {}),
        scope = effectScope(),
        login = scope.run(() => useDingTalkLogin(done));
    if (!login) throw new Error('scope missing');
    const pending = login.exchange(body);
    useSession().clear();
    scope.stop();
    finish({ state: 'AUTHENTICATED', session: dto });
    await pending;
    expect(useSession().session).toBeNull();
    expect(done).not.toHaveBeenCalled();
});
it('IAM-01 交换丢响应只查询当前会话，不重发授权码或恢复保存的密钥', async () => {
    const done = vi.fn(async () => {}),
        login = useDingTalkLogin(done);
    mocks.request.mockRejectedValueOnce(new RequestFailure('unknown', 'CONNECTION_INTERRUPTED', '合成丢响应'));
    await login.exchange(body);
    expect(login.unknown.value).toBe(true);
    mocks.request.mockResolvedValueOnce(dto);
    await login.reconcile();
    expect(mocks.request.mock.calls.map((call) => call[0])).toEqual(['/api/auth/dingtalk/exchange', '/api/session']);
    expect(done).toHaveBeenCalledOnce();
    expect(storage.size).toBe(0);
});
it('IAM-01 无法保存挑战UUID时不发起登录，明确提示尚未发送', async () => {
    vi.stubGlobal('sessionStorage', {
        setItem: () => {
            throw new Error('synthetic quota');
        },
    });
    const login = useDingTalkLogin(async () => {});
    expect(await login.challenge('PC_OAUTH')).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
    expect(login.failure.value?.code).toBe('RECOVERY_UNAVAILABLE');
    expect(login.failure.value?.kind).toBe('rejected');
});
