import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope } from 'vue';
import { useLatestRead } from './read';
import { useSession } from '../stores/session';
const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../api', async (original) => ({ ...(await original<typeof import('../api')>()), request: mocks.request }));
beforeEach(() => {
    setActivePinia(createPinia());
    mocks.request.mockReset();
});
afterEach(() => vi.restoreAllMocks());
const schema = { parse: (value: unknown) => value };
it('APR-06 IAM-04 最新筛选胜出，旧审批读取不能覆盖新的筛选结果', async () => {
    let finish: (value: unknown) => void = () => {};
    mocks.request
        .mockReturnValueOnce(
            new Promise((resolve) => {
                finish = resolve;
            }),
        )
        .mockResolvedValueOnce({ id: 'new' });
    const reader = useLatestRead(schema),
        pending = reader.load('/old');
    await reader.load('/new');
    finish({ id: 'old' });
    await pending;
    expect(reader.value.value).toEqual({ id: 'new' });
});
it('IAM-04 页面卸载和认证降级后不恢复审批名单或通知缓存', async () => {
    let finish: (value: unknown) => void = () => {};
    mocks.request.mockReturnValueOnce(
        new Promise((resolve) => {
            finish = resolve;
        }),
    );
    const scope = effectScope(),
        reader = scope.run(() => useLatestRead(schema));
    if (!reader) throw new Error('scope missing');
    const pending = reader.load('/approvals');
    useSession().clear();
    scope.stop();
    finish({ rows: [{ name: '合成敏感名单' }] });
    await pending;
    expect(reader.value.value).toBeNull();
});
