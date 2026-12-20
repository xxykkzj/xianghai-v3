import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope } from 'vue';
import { RequestFailure } from '../api';
import { useSession } from '../stores/session';
import { useStaffAccess } from './access';

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), request: mocks.request }));
const actor = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const staffId = '00000000-0000-4000-8000-000000000004';
const item = () => ({ id: staffId, name: '合成待授权', enabled: true, roles: [] });
const dto = (id = actor) => ({ staff: { id, name: '合成员工', status: 'ACTIVE' as const }, roles: ['ADMIN' as const], capabilities: ['staff.read' as const, 'staff.manage' as const], csrfToken: 'synthetic-csrf-only' });
let storage: Map<string, string>;
beforeEach(() => {
  setActivePinia(createPinia()); mocks.request.mockReset();
  useSession().session = dto(); storage = new Map();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  });
});
afterEach(() => vi.unstubAllGlobals());

it('INV-G original staff mutation is replayed with the same UUID and body after a lost response', async () => {
  const source = item();
  mocks.request.mockResolvedValueOnce({ staff: [source] });
  const controller = useStaffAccess(); await controller.initialize();
  controller.staff.value[0]!.roles = ['HOUSEKEEPING'];
  mocks.request.mockRejectedValueOnce(new RequestFailure('unknown', 'CONNECTION_INTERRUPTED', '合成丢响应'));
  await controller.save(controller.staff.value[0]!);
  const original = JSON.parse(storage.get(`hms:staff-access:${actor}`)!) as { key: string; roles: string[] };
  expect(original.key).toMatch(/^[a-f\d-]{36}$/);
  expect(controller.canEdit.value).toBe(false);
  controller.staff.value[0]!.roles = ['ADMIN'];
  mocks.request.mockResolvedValueOnce({ staff: { ...source, roles: ['HOUSEKEEPING'] } }).mockResolvedValueOnce(dto());
  await controller.reconcile();
  expect(mocks.request.mock.calls[2]?.[2]).toMatchObject({ method: 'PUT', body: { roles: ['HOUSEKEEPING'], enabled: true }, idempotencyKey: original.key });
  expect(storage.size).toBe(0); expect(controller.saved.value).toBe(true);
  expect(JSON.stringify(original)).not.toMatch(/合成|csrf/);
});

it.each(['success', 'rejection'] as const)('IAM-04 late %s after switching actor cannot change UI or either actor recovery namespace', async outcome => {
  mocks.request.mockResolvedValueOnce({ staff: [item()] });
  const scope = effectScope(), controller = scope.run(useStaffAccess)!;
  await controller.initialize();
  let finish: (value: unknown) => void = () => {}, fail: (error: unknown) => void = () => {};
  mocks.request.mockReturnValueOnce(new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
  const waiting = controller.save(controller.staff.value[0]!);
  const original = storage.get(`hms:staff-access:${actor}`);
  expect(original).toBeTruthy();
  const otherPending = JSON.stringify({ staffId, roles: ['FRONT_DESK'], enabled: true, key: crypto.randomUUID() });
  storage.set(`hms:staff-access:${other}`, otherPending);
  const session = useSession(); session.clear(); session.acceptLogin(dto(other), session.epoch);
  if (outcome === 'success') finish({ staff: { ...item(), roles: ['HOUSEKEEPING'] } });
  else fail(new RequestFailure('rejected', 'FORBIDDEN', '合成撤岗', undefined, 403));
  await waiting;
  expect(controller.staff.value).toEqual([]); expect(controller.failure.value).toBeNull(); expect(controller.saved.value).toBe(false);
  expect(storage.get(`hms:staff-access:${actor}`)).toBe(original);
  expect(storage.get(`hms:staff-access:${other}`)).toBe(otherPending);
  expect(mocks.request).toHaveBeenCalledTimes(2);
  await controller.reconcile(); expect(mocks.request).toHaveBeenCalledTimes(2);
  scope.stop();
});

it('IAM-04 disposing the owning view protects its unresolved UUID from a late successful write', async () => {
  mocks.request.mockResolvedValueOnce({ staff: [item()] });
  const scope = effectScope(), controller = scope.run(useStaffAccess)!; await controller.initialize();
  let finish: (value: unknown) => void = () => {};
  mocks.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const waiting = controller.save(controller.staff.value[0]!);
  const original = storage.get(`hms:staff-access:${actor}`);
  scope.stop(); finish({ staff: item() }); await waiting;
  expect(storage.get(`hms:staff-access:${actor}`)).toBe(original);
  expect(controller.saved.value).toBe(false); expect(mocks.request).toHaveBeenCalledTimes(2);
});

it('IAM-04 a late staff read after authorization loss cannot restore directory names', async () => {
  let finish: (value: unknown) => void = () => {};
  mocks.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const scope = effectScope(), controller = scope.run(useStaffAccess)!;
  const waiting = controller.initialize(); useSession().clear(); finish({ staff: [item()] }); await waiting;
  expect(controller.staff.value).toEqual([]); expect(controller.canEdit.value).toBe(false);
  expect(controller.failure.value).toBeNull(); scope.stop();
});
