import { onScopeDispose, ref, shallowRef, watch } from 'vue';
import { StayHistoryResponseSchema, type StayHistoryResponse, type StayHistorySearch } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../api';
import { useSession } from '../stores/session';
import { canReadStayHistory, hasHistoryQuery } from './query';

export function useStayHistoryReader() {
  const session = useSession(), epoch = session.epoch;
  const value = shallowRef<StayHistoryResponse | null>(null);
  const failure = shallowRef<RequestFailure | null>(null);
  const loading = ref(false), restricted = ref(false);
  let controller: AbortController | undefined;

  function reset() {
    controller?.abort();
    controller = undefined;
    value.value = null;
    failure.value = null;
    loading.value = false;
  }

  async function search(input: StayHistorySearch) {
    reset();
    const csrfToken = session.session?.csrfToken;
    if (session.epoch !== epoch || !csrfToken || !canReadStayHistory(session.has) || !hasHistoryQuery(input)) return;
    const attempt = new AbortController();
    controller = attempt;
    const current = () => controller === attempt && session.epoch === epoch && canReadStayHistory(session.has);
    loading.value = true;
    try {
      const result = await request('/api/people/stay-history/search', StayHistoryResponseSchema, {
        method: 'POST', csrfToken, body: input, signal: attempt.signal, idempotencyKey: crypto.randomUUID(),
      });
      if (current()) {
        restricted.value = false;
        value.value = result;
      }
    } catch (error: unknown) {
      if (!current()) return;
      failure.value = toFailure(error);
      if ([401, 403].includes(failure.value.httpStatus ?? 0)) {
        restricted.value = true;
        await session.refresh();
      }
    } finally {
      if (controller === attempt) loading.value = false;
    }
  }

  watch(() => session.epoch, reset, { flush: 'sync' });
  onScopeDispose(reset);
  return { value, failure, loading, restricted, reset, search };
}
