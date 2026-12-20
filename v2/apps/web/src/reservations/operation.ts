import { computed, getCurrentScope, onScopeDispose, ref, shallowRef } from 'vue';
import { ApiErrorSchema, OperationReceiptSchema } from '@hms/contracts';
import { request, RequestFailure, toFailure, type Schema } from '../api';
import { useSession } from '../stores/session';

export type WriteMethod = 'POST' | 'PUT' | 'PATCH';

/** Only the operation UUID survives refresh. Sensitive request bodies stay in memory. */
export function useProtectedOperation(scope: string, recovered: (body: unknown) => Promise<void>, receiptOptions?: { url: (key: string) => string; schema: Schema<{ state: 'NOT_FOUND' } | { state: 'COMPLETED'; status: number; body: unknown }>; allowReentry?: (url: string, method: WriteMethod) => boolean }) {
  const session = useSession();
  const storageKey = `hms:reservation-operation:${session.session?.staff.id}:${scope}`;
  const pendingKey = ref<string | null>(null);
  const failure = shallowRef<RequestFailure | null>(null);
  const busy = ref(false);
  const success = ref('');
  const receiptMissing = ref(false);
  let alive = true;
  const sessionEpoch = session.epoch;
  const active = () => alive && session.epoch === sessionEpoch;
  const canReenterRequest = computed(() => active() && !!receiptOptions?.allowReentry && receiptMissing.value && pendingKey.value !== null && !busy.value);
  const blocked = computed(() => !active() || busy.value || (pendingKey.value !== null && !canReenterRequest.value) || failure.value?.code === 'RECOVERY_UNAVAILABLE');
  const canReenterDraft = computed(() => active() && receiptMissing.value && pendingKey.value !== null && !busy.value);
  let inMemory: { url: string; body: unknown; schema: Schema<unknown>; method: WriteMethod } | null = null;
  if (getCurrentScope()) onScopeDispose(() => { alive = false; inMemory = null; });
  try {
    const value = sessionStorage.getItem(storageKey);
    if (value !== null) {
      if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) throw new Error('Invalid operation');
      pendingKey.value = value;
      failure.value = new RequestFailure('unknown', 'OUTCOME_UNKNOWN', '上次提交结果尚未确认。名单原文没有存入浏览器，请先核对服务端回执。');
    }
  } catch {
    failure.value = new RequestFailure('rejected', 'RECOVERY_UNAVAILABLE', '无法读取操作核对编号。请保留本机资料并联系管理员核对。');
  }
  function clear() {
    try { sessionStorage.removeItem(storageKey); pendingKey.value = null; inMemory = null; receiptMissing.value = false; }
    catch { throw new RequestFailure('rejected', 'RECOVERY_UNAVAILABLE', '服务器结果已确认，但本机核对编号无法清理。请保留编号并联系管理员。'); }
  }
  async function accept(body: unknown) {
    clear();
    try { await recovered(body); }
    catch { failure.value = new RequestFailure('rejected', 'REFRESH_FAILED', '提交已经确认，重新读取资料失败，请刷新核对最新记录。'); }
  }
  async function rejected(error: unknown, definitiveWrite = true) {
    failure.value = toFailure(error);
    // A conflicting re-entry must recover the original receipt, never replay the changed body.
    if (failure.value.code === 'IDEMPOTENCY_CONFLICT') { inMemory = null; receiptMissing.value = false; }
    if (failure.value.code === 'IDEMPOTENCY_CONFLICT' || (!definitiveWrite && ![401, 403].includes(failure.value.httpStatus ?? 0) && failure.value.code !== 'RECOVERY_UNAVAILABLE')) {
      const original = failure.value;
      failure.value = new RequestFailure('unknown', original.code, '尚未确认原操作结果，请继续核对原编号。' + original.message, original.requestId, original.httpStatus, original.details);
    }
    if (failure.value.kind === 'rejected' && ![401, 403].includes(failure.value.httpStatus ?? 0) && failure.value.code !== 'RECOVERY_UNAVAILABLE') {
      try { clear(); } catch (storageError: unknown) { failure.value = toFailure(storageError); }
    }
    if ([401, 403].includes(failure.value.httpStatus ?? 0)) await session.refresh();
  }
  async function send() {
    if (!active() || !inMemory || !pendingKey.value || busy.value) return;
    const csrfToken = session.session?.csrfToken;
    if (!csrfToken) { failure.value = new RequestFailure('rejected', 'AUTH_REQUIRED', '请重新登录后核对原操作。'); return; }
    busy.value = true; failure.value = null; success.value = '';
    try {
      const result = await request(inMemory.url, inMemory.schema, { method: inMemory.method, body: inMemory.body, csrfToken, idempotencyKey: pendingKey.value });
      if (active()) await accept(result);
    } catch (error: unknown) { if (active()) await rejected(error); }
    finally { busy.value = false; }
  }
  async function run(url: string, body: unknown, schema: Schema<unknown>, method: WriteMethod = 'POST', resumeKey?: string) {
    if (blocked.value) return;
    if (pendingKey.value) {
      if (!canReenterRequest.value || !receiptOptions?.allowReentry?.(url, method)) return;
    } else {
      const key = resumeKey ?? crypto.randomUUID();
      try { sessionStorage.setItem(storageKey, key); }
      catch { failure.value = new RequestFailure('rejected', 'RECOVERY_STORAGE_FULL', '浏览器无法保存核对编号，尚未提交。请恢复浏览器存储后再试。'); return; }
      pendingKey.value = key;
    }
    receiptMissing.value = false;
    inMemory = { url, body: JSON.parse(JSON.stringify(body)) as unknown, schema, method };
    const key = pendingKey.value;
    await send();
    return key;
  }
  async function reconcile() {
    if (!active() || !pendingKey.value || busy.value) return;
    if (inMemory) { await send(); return; }
    busy.value = true; failure.value = null; receiptMissing.value = false;
    try {
      const receipt = await request(receiptOptions?.url(pendingKey.value) ?? `/api/reservation-operations/${pendingKey.value}`, receiptOptions?.schema ?? OperationReceiptSchema);
      if (!active()) return;
      if (receipt.state === 'NOT_FOUND') {
        receiptMissing.value = true;
        failure.value = new RequestFailure('unknown', 'OUTCOME_UNKNOWN', '尚未找到处理回执，不能判定原操作未执行。请稍后再核对；名单草稿可重新读取服务端已保存版本。');
        return;
      }
      if (receipt.status >= 400) {
        const error = ApiErrorSchema.parse(receipt.body);
        await rejected(new RequestFailure(receipt.status >= 500 ? 'unknown' : 'rejected', error.code, error.message, error.requestId, receipt.status, error.details));
        return;
      }
      await accept(receipt.body);
    } catch (error: unknown) { if (active()) await rejected(error, false); }
    finally { busy.value = false; }
  }
  async function retryDraft(url: string, body: unknown, schema: Schema<unknown>) {
    if (!active() || !canReenterDraft.value || !/^\/api\/(?:reservation-drafts|approval-correction-drafts)\/[a-f\d-]{36}$/.test(url)) return;
    inMemory = { url, body: JSON.parse(JSON.stringify(body)) as unknown, schema, method: 'PUT' };
    receiptMissing.value = false;
    await send();
  }
  return { pendingKey, failure, busy, blocked, success, canReenterDraft, canReenterRequest, run, reconcile, retryDraft };
}
