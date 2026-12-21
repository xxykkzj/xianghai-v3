import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { logoutAccount, recoverAccountSession, runSessionNavigation } from './account-session';
import { RequestFailure, request } from './api';
import { useSession } from './stores/session';

vi.mock('./api', async (original) => ({ ...(await original<typeof import('./api')>()), request: vi.fn() }));

const dto = {
  staff: { id: 'synthetic-account', status: 'ACTIVE' as const, name: '合成员工' },
  roles: [], capabilities: [], csrfToken: 'synthetic-csrf-token'.repeat(2),
};
const returnTo = '/history?from=t40#main-content';
const failure = (code: string, status: number) => new RequestFailure('rejected', code, code, undefined, status);
const mockRequest = vi.mocked(request);

beforeEach(() => {
  setActivePinia(createPinia());
  mockRequest.mockReset();
});

function setup() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: {} }, { path: '/login', component: {} }],
  });
  const replace = vi.spyOn(router, 'replace');
  const store = useSession();
  store.acceptLogin(dto, store.epoch);
  return { store, router, replace };
}

it.each(['AUTH_REQUIRED', 'SESSION_EXPIRED'])('R06 refreshes %s and preserves the safe return path for login', async code => {
  const { store, router, replace } = setup();
  mockRequest.mockRejectedValueOnce(failure(code, 401));
  await recoverAccountSession(failure(code, 401), store, router, store.epoch, returnTo);
  expect(mockRequest).toHaveBeenCalledWith('/api/session', expect.anything());
  expect(store.session).toBeNull();
  expect(replace).toHaveBeenCalledExactlyOnceWith({ path: '/login', query: { returnTo } });
});

it('R06 refreshes stale CSRF before ending the session and drops an external return address', async () => {
  const { store, router, replace } = setup();
  const refreshed = { ...dto, csrfToken: 'refreshed-csrf-token'.repeat(2) };
  mockRequest.mockResolvedValueOnce(refreshed).mockResolvedValueOnce({ ok: true });
  await recoverAccountSession(failure('CSRF_INVALID', 403), store, router, store.epoch, '//outside.invalid/');
  expect(mockRequest).toHaveBeenNthCalledWith(1, '/api/session', expect.anything());
  expect(mockRequest).toHaveBeenNthCalledWith(2, '/api/logout', expect.anything(), expect.objectContaining({ csrfToken: refreshed.csrfToken }));
  expect(store.session).toBeNull();
  expect(replace).toHaveBeenCalledExactlyOnceWith({ path: '/login' });
});

it('R06 keeps the wrong-current-password failure in the form with the session intact', async () => {
  const { store, router, replace } = setup();
  const wrongPassword = failure('ACCOUNT_PASSWORD_INVALID', 401);
  expect(await recoverAccountSession(wrongPassword, store, router, store.epoch, returnTo)).toBe(wrongPassword);
  expect(store.session).toEqual(dto);
  expect(mockRequest).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

it('R06 lets the first-name dialog end the current device session', async () => {
  const { store, router, replace } = setup();
  mockRequest.mockResolvedValueOnce({ ok: true });
  await logoutAccount(store, router, 'synthetic-logout');
  expect(mockRequest).toHaveBeenCalledExactlyOnceWith('/api/logout', expect.anything(), expect.objectContaining({ csrfToken: dto.csrfToken }));
  expect(store.session).toBeNull();
  expect(replace).toHaveBeenCalledExactlyOnceWith({ path: '/login' });
});

it('R07 #1 reloads the home page for the new employee without logging them out', async () => {
  const { store, router, replace } = setup();
  const other = {
    ...dto, staff: { ...dto.staff, id: 'synthetic-other', name: '另一位合成员工' },
    csrfToken: 'other-csrf-token'.repeat(2),
  };
  mockRequest.mockRejectedValueOnce(failure('CSRF_INVALID', 403)).mockResolvedValueOnce(other);

  await logoutAccount(store, router, 'synthetic-logout');

  expect(mockRequest).toHaveBeenCalledTimes(2);
  expect(mockRequest).toHaveBeenNthCalledWith(1, '/api/logout', expect.anything(), expect.objectContaining({ csrfToken: dto.csrfToken }));
  expect(mockRequest).toHaveBeenNthCalledWith(2, '/api/session', expect.anything());
  expect(store.session).toEqual(other);
  expect(replace).toHaveBeenCalledExactlyOnceWith({ path: '/', force: true });
});

it('R07 #1 logs out the same employee after refreshing stale CSRF', async () => {
  const { store, router, replace } = setup();
  const refreshed = { ...dto, csrfToken: 'refreshed-csrf-token'.repeat(2) };
  const key = 'synthetic-logout';
  mockRequest.mockRejectedValueOnce(failure('CSRF_INVALID', 403)).mockResolvedValueOnce(refreshed).mockResolvedValueOnce({ ok: true });

  await logoutAccount(store, router, key);

  expect(mockRequest).toHaveBeenCalledTimes(3);
  expect(mockRequest).toHaveBeenNthCalledWith(1, '/api/logout', expect.anything(), expect.objectContaining({ csrfToken: dto.csrfToken, idempotencyKey: key }));
  expect(mockRequest).toHaveBeenNthCalledWith(2, '/api/session', expect.anything());
  expect(mockRequest).toHaveBeenNthCalledWith(3, '/api/logout', expect.anything(), expect.objectContaining({ csrfToken: refreshed.csrfToken, idempotencyKey: key }));
  expect(store.session).toBeNull();
  expect(replace).toHaveBeenCalledExactlyOnceWith({ path: '/login' });
});

it('R06 allows one session correction while navigation is pending', async () => {
  const { router } = setup();
  const second = vi.fn();
  const first = runSessionNavigation(router, () => router.replace('/login'));
  await runSessionNavigation(router, second);
  expect(second).not.toHaveBeenCalled();
  await first;
});
