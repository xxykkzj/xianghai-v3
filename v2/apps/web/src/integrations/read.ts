import { getCurrentScope, onScopeDispose, ref, shallowRef } from 'vue';
import { request, toFailure, type RequestFailure, type Schema } from '../api';
import { useSession } from '../stores/session';
/** A read is bound to both this view and its authentication epoch. */
export function useLatestRead<T>(schema: Schema<T>) {
    const session = useSession(),
        epoch = session.epoch;
    const value = shallowRef<T | null>(null),
        failure = shallowRef<RequestFailure | null>(null),
        loading = ref(false);
    let sequence = 0,
        alive = true,
        controller: AbortController | null = null;
    const active = (current: number) => alive && current === sequence && epoch === session.epoch;
    async function load(target: string | { url: string; body: object }): Promise<T | null> {
        const current = ++sequence;
        controller?.abort();
        controller = new AbortController();
        loading.value = true;
        failure.value = null;
        try {
            const { signal } = controller;
            const result = typeof target === 'string' ? await request(target, schema, { signal })
                : await request(target.url, schema, {
                    method: 'POST', body: target.body, signal,
                    csrfToken: session.session?.csrfToken ?? '', idempotencyKey: crypto.randomUUID(),
                });
            if (!active(current)) return null;
            value.value = result;
            return result;
        } catch (error: unknown) {
            if (active(current)) {
                failure.value = toFailure(error);
                if ([401, 403].includes(failure.value.httpStatus ?? 0)) await session.refresh();
            }
            return null;
        } finally {
            if (active(current)) loading.value = false;
        }
    }
    function invalidate() {
        ++sequence;
        controller?.abort();
        loading.value = false;
    }
    if (getCurrentScope())
        onScopeDispose(() => {
            alive = false;
            invalidate();
            value.value = null;
        });
    return { value, failure, loading, load, invalidate };
}
