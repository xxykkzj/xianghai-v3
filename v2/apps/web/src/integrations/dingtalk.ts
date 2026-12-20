import { getCurrentScope, onScopeDispose, ref, shallowRef } from 'vue';
import {
    DingTalkChallengeResponseSchema,
    DingTalkExchangeResponseSchema,
    type DingTalkFlow,
    type DingTalkExchangeInput,
} from '@hms/contracts';
import { request, RequestFailure, toFailure, type RequestFailure as Failure } from '../api';
import { useSession } from '../stores/session';
export const AUTH_CHALLENGE_KEY = 'hms:dingtalk-challenge';
export function useDingTalkLogin(done: () => Promise<void>) {
    const session = useSession(),
        epoch = session.epoch,
        busy = ref(false),
        failure = shallowRef<Failure | null>(null),
        unknown = ref(false);
    let alive = true;
    const active = () => alive && session.epoch === epoch;
    if (getCurrentScope())
        onScopeDispose(() => {
            alive = false;
        });
    async function challenge(flow: DingTalkFlow) {
        if (!active() || busy.value) return null;
        busy.value = true;
        failure.value = null;
        unknown.value = false;
        const key = crypto.randomUUID();
        try {
            try {
                sessionStorage.setItem(AUTH_CHALLENGE_KEY, key);
            } catch {
                throw new RequestFailure(
                    'rejected',
                    'RECOVERY_UNAVAILABLE',
                    '浏览器无法保存登录核对编号，尚未发起登录。请恢复浏览器存储后再试。',
                );
            }
            const result = await request('/api/auth/dingtalk/challenges', DingTalkChallengeResponseSchema, {
                method: 'POST',
                body: { flow },
                idempotencyKey: key,
            });
            if (!active()) return null;
            return result.challenge;
        } catch (error: unknown) {
            if (active()) failure.value = toFailure(error);
            return null;
        } finally {
            if (active()) busy.value = false;
        }
    }
    async function exchange(body: DingTalkExchangeInput) {
        if (!active() || busy.value) return;
        busy.value = true;
        failure.value = null;
        try {
            const result = await request('/api/auth/dingtalk/exchange', DingTalkExchangeResponseSchema, {
                method: 'POST',
                body,
                idempotencyKey: crypto.randomUUID(),
            });
            if (!active()) return;
            if (result.state === 'REAUTHENTICATE') {
                failure.value = new RequestFailure('rejected', 'DINGTALK_REAUTHENTICATE', result.message);
                return;
            }
            try {
                sessionStorage.removeItem(AUTH_CHALLENGE_KEY);
            } catch {
                /* Only the UUID remains; it cannot authenticate. */
            }
            if (session.acceptLogin(result.session, epoch)) await done();
        } catch (error: unknown) {
            if (active()) {
                failure.value = toFailure(error);
                unknown.value = failure.value.kind === 'unknown';
            }
        } finally {
            if (active()) busy.value = false;
        }
    }
    async function reconcile() {
        if (!active() || busy.value) return;
        busy.value = true;
        await session.refresh();
        if (!alive) return;
        if (session.session) {
            await done();
            return;
        }
        busy.value = false;
        unknown.value = false;
        failure.value =
            session.problem ??
            new RequestFailure(
                'rejected',
                'DINGTALK_REAUTHENTICATE',
                '当前没有可用登录会话，请重新发起钉钉登录。授权码不能重复使用。',
            );
    }
    return { busy, failure, unknown, challenge, exchange, reconcile };
}
