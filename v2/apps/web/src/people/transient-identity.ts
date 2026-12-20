import { onScopeDispose, ref, shallowRef, watch } from 'vue';
import type { IdentityDocument } from '@hms/contracts';
import { toFailure, type RequestFailure } from '../api';

/** Full identity exists only in the current visible view. No browser storage or recovery receipt. */
export function useTransientIdentity(allowed: () => boolean) {
  const document = shallowRef<IdentityDocument | null>(null);
  const loading = ref(false);
  const failure = shallowRef<RequestFailure | null>(null);
  const revealed = ref(false);
  let controller: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sequence = 0;
  let alive = true;
  function clear() {
    sequence++;
    controller?.abort(); controller = null;
    clearTimeout(timer); timer = undefined;
    document.value = null; revealed.value = false; loading.value = false; failure.value = null;
  }
  async function reveal(load: (signal: AbortSignal) => Promise<IdentityDocument | null>) {
    clear();
    if (!alive || !allowed()) return;
    const current = sequence;
    const requestController = new AbortController(); controller = requestController;
    loading.value = true;
    try {
      const result = await load(requestController.signal);
      if (!alive || sequence !== current || !allowed()) return;
      document.value = result; revealed.value = true;
      timer = setTimeout(clear, 30_000);
    } catch (error: unknown) {
      if (alive && sequence === current && !requestController.signal.aborted && allowed()) failure.value = toFailure(error);
    } finally {
      if (sequence === current) { loading.value = false; controller = null; }
    }
  }
  const visibility = () => { if (globalThis.document.visibilityState !== 'visible') clear(); };
  if (typeof window !== 'undefined') window.addEventListener('blur', clear);
  if (typeof globalThis.document !== 'undefined') globalThis.document.addEventListener('visibilitychange', visibility);
  watch(allowed, value => { if (!value) clear(); }, { flush: 'sync' });
  onScopeDispose(() => {
    alive = false; clear();
    if (typeof window !== 'undefined') window.removeEventListener('blur', clear);
    if (typeof globalThis.document !== 'undefined') globalThis.document.removeEventListener('visibilitychange', visibility);
  });
  return { document, loading, revealed, failure, reveal, clear };
}
