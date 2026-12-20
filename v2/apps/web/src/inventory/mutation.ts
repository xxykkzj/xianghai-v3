import { computed, ref, shallowRef } from 'vue';
import { request, RequestFailure, toFailure, type Schema } from '../api';
import { useSession } from '../stores/session';

interface PendingMutation { operation: string; url: string; method: 'POST' | 'PUT'; body: unknown; key: string }
export interface MutationDefinition { schema: Schema<unknown>; path: RegExp }

/** Persist the exact operation before sending it. No authentication tokens are stored. */
export function useMutation(scope: string, definitions: Record<string, MutationDefinition>, onSuccess: (operation: string, value: unknown) => Promise<void>) {
  const session = useSession();
  const storageKey = `hms:inventory:${session.session?.staff.id}:${scope}`;
  const pending = shallowRef<PendingMutation | null>(null);
  const failure = shallowRef<RequestFailure | null>(null);
  const busy = ref(false);
  const success = ref('');
  const blocked = computed(() => busy.value || pending.value !== null || failure.value?.code === 'RECOVERY_UNAVAILABLE');
  try {
    const stored = sessionStorage.getItem(storageKey);
    if (stored) {
      const value: unknown = JSON.parse(stored);
      if (typeof value !== 'object' || value === null || !('operation' in value) || typeof value.operation !== 'string'
        || !('url' in value) || typeof value.url !== 'string' || !('method' in value) || (value.method !== 'POST' && value.method !== 'PUT')
        || !('body' in value) || !('key' in value) || typeof value.key !== 'string' || !/^[a-f\d-]{36}$/.test(value.key)
        || !definitions[value.operation]?.path.test(value.url)) throw new Error('无效核对记录');
      pending.value = { operation: value.operation, url: value.url, method: value.method, body: value.body, key: value.key };
      failure.value = new RequestFailure('unknown', 'OUTCOME_UNKNOWN', '上次提交尚未确认，请先用原请求核对。');
    }
  } catch {
    // Keep an unreadable pending record rather than silently overwriting a possibly committed request.
    failure.value = new RequestFailure('rejected', 'RECOVERY_UNAVAILABLE', '无法读取本页的核对记录。请保留当前浏览器资料，联系管理员核对后再办理。');
  }

  async function send() {
    const item = pending.value;
    if (!item || busy.value) return;
    const definition = definitions[item.operation];
    if (!definition?.path.test(item.url)) return;
    const csrfToken = session.session?.csrfToken;
    if (!csrfToken) { failure.value = new RequestFailure('rejected', 'AUTH_REQUIRED', '请重新登录后用原请求核对。'); return; }
    busy.value = true;
    success.value = '';
    failure.value = null;
    try {
      const result = await request(item.url, definition.schema, { method: item.method, body: item.body, csrfToken, idempotencyKey: item.key });
      success.value = '已保存。';
      try { sessionStorage.removeItem(storageKey); pending.value = null; }
      catch { failure.value = new RequestFailure('rejected', 'RECOVERY_UNAVAILABLE', '服务器已确认保存，但本机核对记录暂时无法清理。请保留原请求编号，用原请求核对后再继续。'); }
      try { await onSuccess(item.operation, result); }
      catch { failure.value = new RequestFailure('rejected', 'REFRESH_FAILED', '保存已经确认，但重新读取资料失败。请刷新本页核对最新资料。'); }
    } catch (error: unknown) {
      failure.value = toFailure(error);
      // Authentication/authorization failures do not prove the original write was not committed.
      if (failure.value.kind === 'rejected' && ![401, 403].includes(failure.value.httpStatus ?? 0)) {
        const refusal = failure.value;
        try { sessionStorage.removeItem(storageKey); pending.value = null; }
        catch { failure.value = new RequestFailure('rejected', 'RECOVERY_UNAVAILABLE', `服务器已拒绝请求：${refusal.message} 本机核对记录暂时无法清理，请保留原请求并联系管理员。`, refusal.requestId, refusal.httpStatus, refusal.details); }
      }
      if (failure.value.httpStatus === 401 || failure.value.httpStatus === 403) await session.refresh();
    } finally { busy.value = false; }
  }
  async function submit(operation: string, url: string, body: unknown, method: 'POST' | 'PUT' = 'POST') {
    if (blocked.value || failure.value?.code === 'RECOVERY_UNAVAILABLE') return;
    if (!definitions[operation]?.path.test(url)) throw new Error('未注册的写入操作');
    const item: PendingMutation = { operation, url, body, method, key: crypto.randomUUID() };
    try { sessionStorage.setItem(storageKey, JSON.stringify(item)); }
    catch {
      failure.value = new RequestFailure('rejected', 'RECOVERY_STORAGE_FULL', '浏览器无法保存本次核对记录，尚未提交。请减小文件或释放本机浏览器存储后再试。');
      return;
    }
    pending.value = item;
    await send();
  }
  return { pending, failure, busy, blocked, success, submit, reconcile: send };
}

export async function uploadBody(file: File, maxBytes: number) {
  if (file.size > maxBytes) throw new RequestFailure('rejected', 'FILE_TOO_LARGE', `文件超过 ${Math.floor(maxBytes / 1024 / 1024)} MB，请缩小后重试。`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return { filename: file.name, contentBase64: btoa(binary) };
}
