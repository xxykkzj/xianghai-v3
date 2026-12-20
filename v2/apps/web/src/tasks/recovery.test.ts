import { afterEach, expect, it, vi } from 'vitest';
import { pendingTaskIds } from './recovery';
const staff = '00000000-0000-4000-8000-000000000003', other = '00000000-0000-4000-8000-000000000002';
const task = '10000000-0000-4000-8000-000000000001', operation = '20000000-0000-4000-8000-000000000001';
function install(entries: [string, string][]) {
  const storage = new Map(entries);
  const removeItem = vi.fn(), setItem = vi.fn();
  vi.stubGlobal('sessionStorage', { get length() { return storage.size; }, key: (index: number) => [...storage.keys()][index] ?? null, getItem: (key: string) => storage.get(key) ?? null, removeItem, setItem });
  return { removeItem, setItem };
}
afterEach(() => vi.unstubAllGlobals());
it('IAM-04 discovers only the current staff task scopes, never another actor or task-create/draft namespace', () => {
  const writes = install([[`hms:reservation-operation:${other}:task:${task}`, operation], [`hms:reservation-operation:${staff}:task-create`, operation], [`hms:reservation-operation:${staff}:draft:${task}`, operation], [`hms:reservation-operation:${staff}:task:${task}`, operation]]);
  expect(pendingTaskIds(staff)).toEqual({ ids: [task], failure: null });
  expect(writes.removeItem).not.toHaveBeenCalled(); expect(writes.setItem).not.toHaveBeenCalled();
});
it('a corrupt operation UUID is retained as a discoverable task for the original protected hook to block and explain', () => {
  const writes = install([[`hms:reservation-operation:${staff}:task:${task}`, 'invalid-operation-uuid']]);
  expect(pendingTaskIds(staff).ids).toEqual([task]);
  expect(writes.removeItem).not.toHaveBeenCalled();
});
it('an invalid task scope is reported, never passed as a task API path or silently discarded', () => {
  const writes = install([[`hms:reservation-operation:${staff}:task:${task}`, operation], [`hms:reservation-operation:${staff}:task:../foreign`, operation]]);
  const result = pendingTaskIds(staff);
  expect(result.ids).toEqual([task]); expect(result.failure?.code).toBe('RECOVERY_UNAVAILABLE');
  expect(writes.removeItem).not.toHaveBeenCalled();
});
it('unreadable browser storage reports a blocking recovery failure instead of claiming there are no unresolved writes', () => {
  vi.stubGlobal('sessionStorage', { get length() { throw new Error('Synthetic inaccessible storage'); } });
  const result = pendingTaskIds(staff);
  expect(result.failure?.code).toBe('RECOVERY_UNAVAILABLE'); expect(result.ids).toEqual([]);
});
