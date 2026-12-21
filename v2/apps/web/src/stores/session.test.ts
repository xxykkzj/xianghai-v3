import { beforeEach, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useSession } from './session';
const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../api', async (original) => ({ ...(await original<typeof import('../api')>()), request: mocks.request }));
beforeEach(() => {
    setActivePinia(createPinia());
    mocks.request.mockReset();
});
const dto = (name: string, capabilities = ['session.read', 'reservations.read']) => ({
    staff: { id: '00000000-0000-4000-8000-000000000002', name, status: 'ACTIVE' },
    roles: ['FRONT_DESK'],
    capabilities,
    csrfToken: 'synthetic-csrf-only',
});
it('IAM-01 IAM-04 a delayed session response cannot restore an identity after logout', async () => {
    let finish: (value: unknown) => void = () => {};
    mocks.request.mockReturnValueOnce(
        new Promise((resolve) => {
            finish = resolve;
        }),
    );
    const store = useSession(),
        pending = store.refresh();
    store.clear();
    finish(dto('合成旧会话'));
    await pending;
    expect(store.session).toBeNull();
    expect(store.loaded).toBe(true);
    expect(store.problem).toBeNull();
});
it('IAM-01 the latest session read wins when an old login response arrives last', async () => {
    let finish: (value: unknown) => void = () => {};
    mocks.request
        .mockReturnValueOnce(
            new Promise((resolve) => {
                finish = resolve;
            }),
        )
        .mockResolvedValueOnce(dto('合成新会话'));
    const store = useSession(),
        old = store.refresh();
    await store.refresh();
    finish(dto('合成旧会话'));
    await old;
    expect(store.session?.staff.name).toBe('合成新会话');
});
it('IAM-04 session epoch changes on authorization changes but not identical refreshes', async () => {
    const store = useSession();
    mocks.request.mockResolvedValue(dto('合成前台'));
    await store.refresh();
    const initial = store.epoch;
    mocks.request.mockResolvedValue(dto('合成新称呼', ['reservations.read', 'session.read']));
    await store.refresh();
    expect(store.epoch).toBe(initial);
    mocks.request.mockResolvedValue(dto('合成前台', ['session.read']));
    await store.refresh();
    expect(store.epoch).toBeGreaterThan(initial);
    expect(store.has('reservations.read')).toBe(false);
});

it('R06 a password setup change can correct an open page without a role change', async () => {
    const store = useSession();
    const current = dto('合成前台');
    mocks.request.mockResolvedValueOnce({ ...current, accountSetup: { profileCompleted: true, mustChangePassword: false } });
    await store.refresh();
    const initial = store.epoch;
    mocks.request.mockResolvedValueOnce({ ...current, accountSetup: { profileCompleted: true, mustChangePassword: true } });
    await store.refresh();
    expect(store.epoch).toBe(initial + 1);
});
