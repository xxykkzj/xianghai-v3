import { AccountOkSchema } from '@hms/contracts';
import type { Router } from 'vue-router';
import { request, toFailure, type RequestFailure } from './api';
import { loginLocation } from './route-access';
import type { useSession } from './stores/session';

type SessionStore = ReturnType<typeof useSession>;
const sessionNavigations = new WeakSet<Router>();

export function sessionNavigationPending(router: Router) {
  return sessionNavigations.has(router);
}

export async function runSessionNavigation(router: Router, action: () => Promise<unknown>) {
  if (sessionNavigationPending(router)) return;
  sessionNavigations.add(router);
  try { await action(); }
  finally { sessionNavigations.delete(router); }
}

export async function endAccountSession(session: SessionStore, router: Router, returnTo?: string) {
  await runSessionNavigation(router, async () => {
    session.clear();
    await router.replace(loginLocation(returnTo));
  });
}

async function revokeSession(csrfToken: string, idempotencyKey: string) {
  try {
    await request('/api/logout', AccountOkSchema, { method: 'POST', body: {}, csrfToken, idempotencyKey });
  } catch (error) {
    if (toFailure(error).httpStatus !== 401) throw error;
  }
}

export async function logoutAccount(session: SessionStore, router: Router, idempotencyKey: string) {
  const csrf = session.session?.csrfToken;
  const epoch = session.epoch;
  try {
    if (csrf) await revokeSession(csrf, idempotencyKey);
  } catch (error) {
    const failure = toFailure(error);
    if (failure.code !== 'CSRF_INVALID') throw error;
    if (session.epoch !== epoch) return;
    const recoveryFailure = await recoverAccountSession(failure, session, router, epoch, '/', idempotencyKey);
    if (recoveryFailure) throw recoveryFailure;
    return;
  }
  if (session.session?.csrfToken === csrf) await endAccountSession(session, router);
}

export async function recoverAccountSession(
  error: unknown, session: SessionStore, router: Router, epoch: number, returnTo: string, idempotencyKey?: string,
): Promise<RequestFailure | null> {
  const failure = toFailure(error);
  if (!['AUTH_REQUIRED', 'SESSION_EXPIRED', 'CSRF_INVALID'].includes(failure.code) || session.epoch !== epoch) return failure;
  const staffId = session.session?.staff.id;
  try {
    await runSessionNavigation(router, async () => {
      await session.refresh();
      const refreshed = session.session;
      if (refreshed) {
        // An older tab must leave a different employee's new session alone.
        if (refreshed.staff.id !== staffId) {
          await router.replace({ path: '/', force: true });
          return;
        }
        await revokeSession(refreshed.csrfToken, idempotencyKey ?? crypto.randomUUID());
        if (session.session?.csrfToken !== refreshed.csrfToken) return;
        session.clear();
      }
      await router.replace(loginLocation(returnTo));
    });
  } catch (recoveryError) {
    return toFailure(recoveryError);
  }
  return null;
}
