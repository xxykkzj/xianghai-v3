import { getCurrentScope, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { CardRiskSnapshotSchema, type CardRiskAction, type CardRiskSnapshot } from '@hms/contracts';
import type { Schema } from '../api';
import { useSession } from '../stores/session';
import type { useProtectedOperation, WriteMethod } from '../reservations/operation';
type Operation = ReturnType<typeof useProtectedOperation>;
interface Command { action: CardRiskAction; url: string; body: Record<string, unknown>; schema: Schema<unknown>; method: WriteMethod; key?: string }
export function useCardRiskConfirmation(operation: Operation, sameKey = false) {
    const session = useSession(), epoch = session.epoch;
    const pending = shallowRef<CardRiskSnapshot | null>(null), confirmed = ref(false), stale = ref(false), requestId = ref<string | undefined>();
    let command: Command | null = null, alive = true;
    const active = () => alive && session.epoch === epoch;
    function clear() { pending.value = null; confirmed.value = false; stale.value = false; requestId.value = undefined; command = null; }
    function settle() {
        if (!active()) { clear(); return; }
        const failure = operation.failure.value;
        if (command && failure?.kind === 'rejected' && failure.httpStatus === 409 && ['CARD_RISK_CONFIRMATION_REQUIRED', 'CARD_RISK_CONFIRMATION_STALE'].includes(failure.code)) {
            const parsed = CardRiskSnapshotSchema.safeParse(failure.details?.['cardRisk']);
            if (parsed.success && parsed.data.action === command.action && operation.pendingKey.value === null && (!sameKey || command.key)) {
                pending.value = parsed.data; confirmed.value = false; stale.value = failure.code === 'CARD_RISK_CONFIRMATION_STALE'; requestId.value = failure.requestId;
                operation.failure.value = null;
                return;
            }
        }
        if (!operation.pendingKey.value && failure?.kind !== 'unknown') command = null;
    }
    async function run(action: CardRiskAction, url: string, body: unknown, schema: Schema<unknown>, method: WriteMethod = 'POST', resumeKey?: string) {
        if (!active()) { clear(); return; }
        if (operation.blocked.value || pending.value) return;
        if (!body || typeof body !== 'object' || Array.isArray(body)) return;
        const original: Command = { action, url, body: JSON.parse(JSON.stringify(body)) as Record<string, unknown>, schema, method };
        command = original;
        const key = await operation.run(url, original.body, schema, method, undefined, resumeKey);
        if (command !== original) return key;
        if (key) original.key = key;
        settle();
        return key;
    }
    async function confirm() {
        if (!active()) { clear(); return; }
        if (!pending.value || !confirmed.value || !command || operation.blocked.value) return;
        const snapshot = pending.value.snapshot, original = command;
        pending.value = null; confirmed.value = false; stale.value = false;
        const field = sameKey ? 'confirmCardRisk' : 'cardRiskConfirmation';
        await operation.run(original.url, { ...original.body, [field]: { snapshot, confirmed: true } },
            original.schema, original.method, undefined, sameKey ? original.key : undefined);
        settle();
    }
    function cancel() { if (!operation.blocked.value) clear(); }
    async function reconcile() { await operation.reconcile(); settle(); }
    const noticeOperation = { ...operation, reconcile };
    watch(() => session.epoch, clear);
    if (getCurrentScope()) onScopeDispose(() => { alive = false; clear(); });
    return { pending, confirmed, stale, requestId, noticeOperation, run, confirm, cancel };
}
