import { onScopeDispose, ref, shallowRef } from 'vue';
import { PeopleOperationReceiptSchema, PeopleResponseSchema, PeopleSearchSchema, type PeopleSearch } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../api';
import { useSession } from '../stores/session';
import { useProtectedOperation } from '../reservations/operation';
export function usePeopleOperation(scope: string, recovered: (body: unknown) => Promise<void>) {
  return useProtectedOperation(`people:${scope}`, recovered, { url: key => `/api/people/operations/${key}`, schema: PeopleOperationReceiptSchema, allowReentry: (url, method) => {
    if (scope === 'new') return method === 'POST' && url === '/api/people';
    if (scope === 'export') return method === 'POST' && url === '/api/people/exports';
    if (scope === 'settings') return method === 'PUT' && url === '/api/people/settings';
    if (scope === 'rotation') return method === 'POST' && url === '/api/people/identity-rotation';
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(scope)) return false;
    return (method === 'PUT' && url === `/api/people/${scope}`) || (method === 'POST' && [ `/api/people/${scope}/archive`, `/api/people/${scope}/restore` ].includes(url));
  } });
}
/** Search terms and identity never enter an URL, recovery pointer, or browser storage. */
export function usePeopleSearch() {
  const session = useSession(), epoch = session.epoch;
  const value = shallowRef<ReturnType<typeof PeopleResponseSchema.parse> | null>(null), failure = shallowRef<RequestFailure | null>(null), loading = ref(false);
  let sequence = 0, alive = true, controller: AbortController | null = null;
  async function search(input: PeopleSearch) {
    const current = ++sequence; controller?.abort(); controller = new AbortController(); value.value = null; failure.value = null;
    const csrfToken=session.session?.csrfToken;
    if (!alive || session.epoch !== epoch || !session.has('people.read') || !csrfToken) return;
    loading.value = true;
    try {
      const body = PeopleSearchSchema.parse(input);
      const result = await request('/api/people/search', PeopleResponseSchema, { method: 'POST', body, csrfToken, idempotencyKey: crypto.randomUUID(), signal: controller.signal });
      if (alive && current === sequence && session.epoch === epoch) value.value = result;
    } catch (error: unknown) {
      if (alive && current === sequence && session.epoch === epoch) { failure.value = toFailure(error); if ([401,403].includes(failure.value.httpStatus ?? 0)) await session.refresh(); }
    } finally { if (current === sequence) loading.value = false; }
  }
  onScopeDispose(() => { alive = false; sequence++; controller?.abort(); value.value = null; });
  return { value, failure, loading, search };
}
