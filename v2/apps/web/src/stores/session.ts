import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import { SessionResponseSchema, type Capability } from '@hms/contracts';
import { request, type RequestFailure, toFailure } from '../api';

type Session = ReturnType<typeof SessionResponseSchema.parse>;
export const useSession = defineStore('session', () => {
  const session = ref<Session | null>(null);
  const problem = ref<RequestFailure | null>(null);
  const loaded = ref(false), epoch = ref(0);
  let sequence = 0;
  const roles = computed(() => session.value?.roles ?? []);
  const has = (capability: Capability) => session.value?.capabilities.includes(capability) === true;

  async function refresh(): Promise<void> {
    const current = ++sequence;
    problem.value = null;
    try {
      const result = await request('/api/session', SessionResponseSchema);
      if (current !== sequence) return;
      const previous = session.value;
      if (!previous ||
        previous.staff.id !== result.staff.id ||
        previous.staff.status !== result.staff.status ||
        previous.csrfToken !== result.csrfToken ||
        [...previous.roles].sort().join('|') !== [...result.roles].sort().join('|') ||
        [...previous.capabilities].sort().join('|') !== [...result.capabilities].sort().join('|') ||
        previous.accountSetup?.mustChangePassword !== result.accountSetup?.mustChangePassword ||
        previous.accountSetup?.profileCompleted !== result.accountSetup?.profileCompleted
      ) ++epoch.value;
      session.value = result;
    } catch (error: unknown) {
      if (current !== sequence) return;
      const failure = toFailure(error);
      if (session.value) ++epoch.value;
      session.value = null;
      if (failure.httpStatus !== 401) problem.value = failure;
    } finally {
      if (current === sequence) loaded.value = true;
    }
  }

  function clear() {
    ++sequence; ++epoch.value;
    session.value = null;
    problem.value = null;
    loaded.value = true;
  }

  function acceptLogin(value: Session, expectedEpoch: number): boolean {
    if (epoch.value !== expectedEpoch) return false;
    ++sequence; ++epoch.value; session.value = value; problem.value = null; loaded.value = true;
    return true;
  }
  return { session, problem, loaded, epoch, roles, has, refresh, clear, acceptLogin };
});
