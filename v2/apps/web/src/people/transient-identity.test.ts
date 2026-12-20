import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { effectScope, ref } from 'vue';
import { useTransientIdentity } from './transient-identity';
const identity = { type: 'PASSPORT' as const, number: 'SYNTHETIC123456' };
const scopes: ReturnType<typeof effectScope>[] = [];
let windowEvents: EventTarget, documentEvents: EventTarget;
function model() {
  const allowed = ref(true), scope = effectScope(); scopes.push(scope);
  return { scope, allowed, view: scope.run(() => useTransientIdentity(() => allowed.value))! };
}
beforeEach(() => {
  vi.useFakeTimers(); windowEvents = new EventTarget(); documentEvents = new EventTarget();
  vi.stubGlobal('window', windowEvents);
  vi.stubGlobal('document', Object.assign(documentEvents, { visibilityState: 'visible' }));
  const forbiddenStorage = { getItem: vi.fn(() => { throw Error('Identity must not use storage'); }), setItem: vi.fn(() => { throw Error('Identity must not use storage'); }) };
  vi.stubGlobal('localStorage', forbiddenStorage); vi.stubGlobal('sessionStorage', forbiddenStorage);
});
afterEach(() => { scopes.splice(0).forEach(scope => scope.stop()); vi.useRealTimers(); vi.unstubAllGlobals(); });
it('IDC-02 PPL-04 完整证件仅瞬时展示，30秒清除且不进入浏览器存储', async () => {
  const m = model(); await m.view.reveal(async () => identity);
  expect(m.view.document.value).toEqual(identity); expect(m.view.revealed.value).toBe(true);
  await vi.advanceTimersByTimeAsync(30_000); expect(m.view.document.value).toBeNull(); expect(m.view.revealed.value).toBe(false);
  expect(localStorage.setItem).not.toHaveBeenCalled(); expect(sessionStorage.setItem).not.toHaveBeenCalled();
});
it.each(['close', 'permission', 'unmount', 'blur', 'hidden'] as const)('IDC-02 %s清除后迟到原文不得重新出现', async action => {
  const m = model(); let resolve: (value: typeof identity) => void = () => {}; let signal: AbortSignal | undefined;
  const pending = m.view.reveal(requestSignal => { signal = requestSignal; return new Promise(done => { resolve = done; }); });
  if (action === 'close') m.view.clear();
  else if (action === 'permission') m.allowed.value = false;
  else if (action === 'unmount') m.scope.stop();
  else if (action === 'blur') windowEvents.dispatchEvent(new Event('blur'));
  else { Object.assign(documentEvents, { visibilityState: 'hidden' }); documentEvents.dispatchEvent(new Event('visibilitychange')); }
  expect(signal?.aborted).toBe(true); resolve(identity); await pending;
  expect(m.view.document.value).toBeNull(); expect(m.view.revealed.value).toBe(false); expect(m.view.loading.value).toBe(false);
});
it('IDC-02 无权限不请求，未知失败不保留输入或原始异常文本', async () => {
  const m = model(), load = vi.fn(async () => identity); m.allowed.value = false; await m.view.reveal(load); expect(load).not.toHaveBeenCalled();
  m.allowed.value = true; await m.view.reveal(async () => { throw Error(identity.number); });
  expect(m.view.document.value).toBeNull(); expect(m.view.failure.value?.message).not.toContain(identity.number);
});
