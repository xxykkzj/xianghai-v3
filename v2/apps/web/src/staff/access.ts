import { computed, getCurrentScope, onScopeDispose, ref, watch } from 'vue';
import { IdSchema, ROLES, StaffListResponseSchema, StaffAccessResponseSchema, type Role } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../api';
import { useSession } from '../stores/session';

type Staff = ReturnType<typeof StaffAccessResponseSchema.parse>['staff'];
interface Mutation { staffId: string; roles: Role[]; enabled: boolean; key: string }

/** Original-key replay remains bound to the actor, authorization epoch, and owning page. */
export function useStaffAccess() {
  const session = useSession();
  const actorId = session.session?.staff.id;
  const epoch = session.epoch;
  // Capture the original actor's namespace. A late response must never clear another login's request.
  const storageKey = `hms:staff-access:${actorId ?? 'anonymous'}`;
  const staff = ref<Staff[]>([]);
  const busy = ref(false);
  const failure = ref<RequestFailure | null>(null);
  const pending = ref<Mutation | null>(null);
  const saved = ref(false);
  let alive = true, sequence = 0, controller: AbortController | null = null;
  const active = () => alive && session.epoch === epoch && session.session?.staff.id === actorId;
  const canEdit = computed(() => active() && session.has('staff.manage') && !busy.value && !pending.value && staff.value.length > 0);

  function remember(mutation: Mutation | null) {
    if (!active()) return;
    pending.value = mutation;
    try {
      if (mutation) sessionStorage.setItem(storageKey, JSON.stringify(mutation));
      else sessionStorage.removeItem(storageKey);
    } catch {
      // Keep the original request in memory when browser storage is unavailable.
    }
  }
  function restorePending() {
    if (!active()) return;
    try {
      const value: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
      if (typeof value !== 'object' || value === null || !('staffId' in value) || !('roles' in value) || !('enabled' in value) || !('key' in value)) return;
      if (!IdSchema.safeParse(value.staffId).success || !IdSchema.safeParse(value.key).success || typeof value.enabled !== 'boolean' || !Array.isArray(value.roles)) return;
      const roles: Role[] = [];
      for (const role of value.roles as unknown[]) {
        if (typeof role !== 'string' || !ROLES.some(known => known === role) || roles.includes(role as Role)) return;
        roles.push(role as Role);
      }
      pending.value = { staffId: value.staffId as string, roles, enabled: value.enabled, key: value.key as string };
      failure.value = toFailure(new Error('pending'));
    } catch {
      // Malformed local UI state never becomes a request.
    }
  }

  async function load() {
    if (!active() || busy.value) return;
    const current = ++sequence;
    controller?.abort(); controller = new AbortController();
    busy.value = true;
    saved.value = false;
    if (!pending.value) failure.value = null;
    try {
      const result = await request('/api/staff', StaffListResponseSchema, { signal: controller.signal });
      if (active() && current === sequence) staff.value = result.staff;
    } catch (error: unknown) {
      if (!active() || current !== sequence) return;
      staff.value = [];
      failure.value = toFailure(error);
      if (failure.value.httpStatus === 401 || failure.value.httpStatus === 403) await session.refresh();
    } finally {
      if (active() && current === sequence) busy.value = false;
    }
  }

  async function submit(input: Mutation) {
    if (!active() || busy.value || !session.has('staff.manage')) return;
    const mutation = { ...input, roles: [...input.roles] };
    const csrfToken = session.session?.csrfToken;
    if (!csrfToken) { await session.refresh(); return; }
    busy.value = true;
    saved.value = false;
    failure.value = null;
    remember(mutation);
    try {
      const result = await request(`/api/staff/${mutation.staffId}/access`, StaffAccessResponseSchema, {
        method: 'PUT',
        body: { roles: mutation.roles, enabled: mutation.enabled },
        csrfToken,
        idempotencyKey: mutation.key,
      });
      if (!active()) return;
      const index = staff.value.findIndex(item => item.id === result.staff.id);
      if (index >= 0) staff.value[index] = result.staff;
      remember(null);
      saved.value = true;
      await session.refresh();
      if (active() && !session.has('staff.read')) staff.value = [];
    } catch (error: unknown) {
      if (!active()) return;
      failure.value = toFailure(error);
      if (failure.value.kind === 'rejected') remember(null);
      if (failure.value.httpStatus === 401 || failure.value.httpStatus === 403) {
        staff.value = [];
        await session.refresh();
      }
    } finally {
      if (active()) busy.value = false;
    }
  }
  function save(item: Staff) {
    if (!canEdit.value) return;
    return submit({ staffId: item.id, roles: [...item.roles], enabled: item.enabled, key: crypto.randomUUID() });
  }
  function reconcile() { if (active() && pending.value && !busy.value) return submit(pending.value); }
  function invalidate() {
    ++sequence; controller?.abort(); staff.value = [];
    busy.value = false; failure.value = null; saved.value = false; pending.value = null;
  }
  watch(() => session.epoch, () => { if (!active()) invalidate(); }, { flush: 'sync' });
  if (getCurrentScope()) onScopeDispose(() => { alive = false; invalidate(); });
  async function initialize() { restorePending(); await load(); }
  return { staff, busy, failure, pending, saved, canEdit, load, save, reconcile, initialize };
}
